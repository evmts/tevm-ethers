import { PREFUNDED_ACCOUNTS } from '@tevm/utils'
import { copyRequest, getBytes, hexlify, Transaction, toQuantity, VoidSigner } from 'ethers'

/**
 * @typedef {import('ethers').JsonRpcPayload} JsonRpcPayload
 * @typedef {import('ethers').JsonRpcResult | import('ethers').JsonRpcError} JsonRpcResponse
 * @typedef {import('@tevm/actions').TevmJsonRpcRequest | import('@tevm/actions').EthJsonRpcRequest} NodeRequest
 * @typedef {(params: Extract<JsonRpcPayload['params'], readonly unknown[]>) => Promise<unknown>} AccountMethod
 */

/** JSON-RPC 2.0 "method not found": how a node says that it does not manage accounts. */
const METHOD_NOT_FOUND = -32601
/** JSON-RPC 2.0 "invalid params". */
const INVALID_PARAMS = -32602

/**
 * The most recent `eth_sendTransaction` of each node, shared by every provider backed by it. The next send waits for it
 * to settle, which keeps two sends from reading the same nonce.
 *
 * @type {WeakMap<object, Promise<unknown>>}
 */
const lastSends = new WeakMap()

/** @param {unknown} address */
const findAccount = (address) =>
	typeof address === 'string'
		? PREFUNDED_ACCOUNTS.find((account) => account.address.toLowerCase() === address.toLowerCase())
		: undefined

/** @param {string} message */
const invalidParams = (message) => Object.assign(new Error(message), { code: INVALID_PARAMS })

/** @param {unknown} address */
const requireAccount = (address) => {
	const account = findAccount(address)
	if (!account) throw invalidParams(`No signer available for ${JSON.stringify(address)}`)
	return account
}

/**
 * Converts a thrown value into a JSON-RPC error object.
 *
 * ethers wraps an error the node reported in `error.error`, or in `error.info.error` for a reverted call. The node's
 * own error is the one with a numeric `code`, so unwrapping to it keeps the code and message the node chose.
 *
 * @param {unknown} reason
 * @returns {import('ethers').JsonRpcError['error']}
 */
const toRpcError = (reason) => {
	for (let inner = reason; typeof inner === 'object' && inner !== null; ) {
		if ('code' in inner && typeof inner.code === 'number' && 'message' in inner) {
			return { code: inner.code, message: String(inner.message), ...('data' in inner ? { data: inner.data } : {}) }
		}
		inner = 'error' in inner ? inner.error : 'info' in inner ? inner.info : undefined
	}
	return { code: -32000, message: reason instanceof Error ? reason.message : String(reason) }
}

/**
 * Lets a provider's Tevm node act as a node that manages accounts.
 *
 * `getSigner` and `listAccounts` ask the node for `eth_accounts`, and a `JsonRpcSigner` asks the node to sign. A Tevm
 * node funds the ten well-known development accounts but supports neither, so this transport answers for it:
 *
 * - `eth_accounts` and `eth_requestAccounts` list the accounts.
 * - `personal_sign`, `eth_sign`, and `eth_signTypedData_v4` sign with the requested account.
 * - `eth_signTransaction` fills in the missing fields of a transaction and returns it signed.
 * - `eth_sendTransaction` also broadcasts it, so the result is the hash of the transaction that gets mined. Sends run
 *   one at a time per node, so concurrent sends get consecutive nonces.
 * - `eth_getTransactionByHash` finds a signed transaction that waits in the node's mempool. A `JsonRpcSigner` looks its
 *   transaction up right after sending, and the node only finds mined ones.
 *
 * Every other request reaches the node unchanged. So does `eth_sendTransaction` from any other sender, and so do all
 * of the account methods above when the node answers `eth_accounts` itself.
 *
 * @param {import('./TevmProvider.js').TevmProvider} provider The provider whose node is extended.
 */
export const withDevAccounts = (provider) => {
	/** @param {JsonRpcPayload} payload */
	const forward = (payload) =>
		/** @type {Promise<JsonRpcResponse>} */ (provider.tevm.send(/** @type {NodeRequest} */ (payload)))

	/** @param {JsonRpcPayload[]} payloads */
	const forwardBulk = (payloads) =>
		/** @type {Promise<JsonRpcResponse[]>} */ (provider.tevm.sendBulk(/** @type {NodeRequest[]} */ (payloads)))

	/** @param {import('ethers').TransactionRequest & { gas?: string, input?: string }} request */
	const signTransaction = async ({ gas, input, ...request }) => {
		const account = requireAccount(request.from)
		if (request.blobVersionedHashes || request.authorizationList) {
			throw invalidParams('Blob and set-code transactions are not supported for development accounts')
		}
		const { from: _, ...fields } = await new VoidSigner(account.address, provider).populateTransaction(
			copyRequest({ ...request, gasLimit: gas ?? null, data: request.data ?? input ?? null }),
		)
		const transaction = Transaction.from(fields)
		transaction.signature = await account.sign({ hash: `0x${transaction.unsignedHash.slice(2)}` })
		return Transaction.from(transaction.serialized)
	}

	/** @type {AccountMethod} */
	const sendTransaction = ([request]) => {
		const send = async () => {
			const transaction = await signTransaction(request)
			const params = [transaction.serialized]
			const response = await forward({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params })
			if ('error' in response) throw response.error
			return response.result
		}
		const sent = (lastSends.get(provider.tevm) ?? Promise.resolve()).then(send, send)
		lastSends.set(provider.tevm, sent)
		return sent
	}

	/** @type {AccountMethod} */
	const listAccounts = async () => PREFUNDED_ACCOUNTS.map((account) => account.address)

	/**
	 * @param {unknown} address
	 * @param {string} data The message bytes as hex.
	 */
	const signMessage = async (address, data) => requireAccount(address).signMessage({ message: { raw: getBytes(data) } })

	/** @type {ReadonlyMap<string, AccountMethod>} */
	const methods = new Map([
		['eth_accounts', listAccounts],
		['eth_requestAccounts', listAccounts],
		['personal_sign', async ([data, address]) => signMessage(address, data)],
		['eth_sign', async ([address, data]) => signMessage(address, data)],
		[
			'eth_signTypedData_v4',
			async ([address, data]) =>
				requireAccount(address).signTypedData(typeof data === 'string' ? JSON.parse(data) : data),
		],
		['eth_signTransaction', async ([request]) => (await signTransaction(request)).serialized],
		['eth_sendTransaction', sendTransaction],
	])

	/**
	 * Finds a transaction in the node's mempool. The pool is the only record of what is pending: it drops a transaction
	 * that is mined, replaced, or removed. An impersonated transaction has no signature to report, so it is not found.
	 *
	 * @param {unknown} hash
	 */
	const findPendingTransaction = async (hash) => {
		if (typeof hash !== 'string') return undefined
		const node = /** @type {Partial<import('@tevm/node').TevmNode>} */ (provider.tevm)
		const pooled = (await node.getTxPool?.())?.getByHash(hash)
		return pooled?.v === undefined ? undefined : toPendingTransaction(Transaction.from(hexlify(pooled.serialize())))
	}

	/** @param {Transaction} transaction */
	const toPendingTransaction = (transaction) => {
		const { data: input, ...fields } = provider.getRpcTransaction(transaction)
		const { signature, hash, to, gasPrice, maxFeePerGas } = transaction
		return {
			...fields,
			input,
			hash,
			to,
			gasPrice: toQuantity(gasPrice ?? maxFeePerGas ?? 0),
			blockHash: null,
			blockNumber: null,
			transactionIndex: null,
			v: toQuantity(signature?.networkV ?? signature?.yParity ?? 0),
			r: signature?.r,
			s: signature?.s,
		}
	}

	/**
	 * Answers a request that needs an account, or returns `undefined` when the request belongs to the node.
	 *
	 * @param {JsonRpcPayload} payload
	 * @returns {Promise<JsonRpcResponse | undefined>}
	 */
	const answer = async (payload) => {
		const { id, method } = payload
		const params = Array.isArray(payload.params) ? payload.params : []
		const envelope = { id, method, jsonrpc: '2.0' }

		if (method === 'eth_getTransactionByHash') {
			const result = await findPendingTransaction(params[0])
			return result && { ...envelope, result }
		}

		const handler = methods.get(method)
		if (!handler || (method === 'eth_sendTransaction' && !findAccount(params[0]?.from))) return undefined
		const accounts = await forward({ jsonrpc: '2.0', id, method: 'eth_accounts', params: [] })
		if (!('error' in accounts) || accounts.error.code !== METHOD_NOT_FOUND) return undefined
		try {
			return { ...envelope, result: await handler(params) }
		} catch (reason) {
			return { ...envelope, error: toRpcError(reason) }
		}
	}

	return {
		/**
		 * @param {JsonRpcPayload} payload
		 * @returns {Promise<JsonRpcResponse>}
		 */
		send: async (payload) => (await answer(payload)) ?? forward(payload),

		/**
		 * @param {JsonRpcPayload[]} payloads
		 * @returns {Promise<JsonRpcResponse[]>}
		 */
		sendBulk: async (payloads) => {
			const answers = await Promise.all(payloads.map(answer))
			// A batch without account requests reaches the node unchanged, and so does its reply.
			if (!answers.some(Boolean)) return forwardBulk(payloads)
			const rest = payloads.filter((_, index) => !answers[index])
			const forwarded = rest.length > 0 ? await forwardBulk(rest) : []
			return [...answers.filter((response) => response !== undefined), ...forwarded]
		},
	}
}
