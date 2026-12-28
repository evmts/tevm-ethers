import { ERC20 } from '@tevm/contract'
import type { TevmNode } from '@tevm/node'
import { PREFUNDED_ACCOUNTS, PREFUNDED_PRIVATE_KEYS } from '@tevm/utils'
import {
	BrowserProvider,
	ContractFactory,
	type JsonRpcPayload,
	parseEther,
	Transaction,
	verifyMessage,
	verifyTypedData,
	Wallet,
} from 'ethers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Contract } from './contract/index.js'
import { TevmProvider } from './TevmProvider.js'

const recipient = `0x${'42'.repeat(20)}` as const
const stranger = `0x${'99'.repeat(20)}` as const
const addresses = PREFUNDED_ACCOUNTS.map((account) => account.address)

const createProvider = async (type: 'auto' | 'manual') => {
	const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type } })
	onTestFinished(() => provider.destroy())
	return provider
}

describe('development account signers', () => {
	it('lists the prefunded accounts and resolves a signer by default, by index, and by address', async () => {
		const provider = await createProvider('auto')
		expect((await provider.listAccounts()).map((signer) => signer.address)).toEqual(addresses)
		expect((await provider.getSigner()).address).toBe(addresses[0])
		expect((await provider.getSigner(3)).address).toBe(addresses[3])
		expect((await provider.getSigner(addresses[4]?.toLowerCase())).address).toBe(addresses[4])
		expect(await provider.getBalance(await provider.getSigner(9))).toBe(parseEther('1000'))
	})

	it('deploys and writes to a contract, and reports the hash and sender of the mined transaction', async () => {
		const provider = await createProvider('auto')
		const [owner, alice] = await provider.listAccounts()
		if (!owner || !alice) throw new Error('expected two signers')
		const deployment = await new ContractFactory(ERC20.abi, ERC20.bytecode, owner).deploy('Token', 'TKN')
		await deployment.waitForDeployment()

		const token = new Contract(await deployment.getAddress(), ERC20.abi, alice)
		const approval = await token.approve(recipient, 42n)
		const receipt = await approval.wait()

		expect(receipt).toMatchObject({ status: 1, hash: approval.hash, from: alice.address })
		expect((await provider.getBlock('latest'))?.transactions).toEqual([approval.hash])
		expect(await token.allowance(PREFUNDED_ACCOUNTS[1].address, recipient)).toBe(42n)
	})

	it('returns a pending transaction in manual mining mode and the mined one afterwards', async () => {
		const provider = await createProvider('manual')
		const errors: unknown[] = []
		provider.on('error', (error) => errors.push(error))
		const signer = await provider.getSigner()

		const sent = await signer.sendTransaction({ to: recipient, value: 5n })
		const pending = await provider.getTransaction(sent.hash)
		expect(pending).toMatchObject({
			hash: sent.hash,
			from: signer.address,
			to: recipient,
			value: 5n,
			blockNumber: null,
		})
		expect(pending?.signature.serialized).toBe(sent.signature.serialized)
		expect(await provider.getTransactionReceipt(sent.hash)).toBeNull()

		await provider.tevm.mine()
		expect(await sent.wait()).toMatchObject({ status: 1, hash: sent.hash, blockNumber: 1 })
		expect(await provider.getTransaction(sent.hash)).toMatchObject({ hash: sent.hash, blockNumber: 1 })
		expect(await provider.getBalance(recipient)).toBe(5n)
		expect(errors).toEqual([])
	})

	it('stops reporting a transaction as pending once it is replaced or dropped', async () => {
		const provider = await createProvider('manual')
		const signer = await provider.getSigner()
		const send = (value: bigint, gwei: bigint) =>
			signer.sendTransaction({
				to: recipient,
				value,
				nonce: 0,
				maxFeePerGas: gwei * 10n ** 9n,
				maxPriorityFeePerGas: gwei * 10n ** 9n,
			})
		const first = await send(1n, 2n)
		const second = await send(2n, 4n)
		expect(second.hash).not.toBe(first.hash)
		await expect(provider.getTransaction(first.hash)).rejects.toThrow('Transaction not found')
		expect(await provider.getTransaction(second.hash)).toMatchObject({ value: 2n, blockNumber: null })

		await provider.send('anvil_dropTransaction', [{ transactionHash: second.hash }])
		await expect(provider.getTransaction(second.hash)).rejects.toThrow('Transaction not found')
	})

	it('finds a pending transaction that another wallet signed, but not an impersonated one', async () => {
		const provider = await createProvider('manual')
		const wallet = new Wallet(PREFUNDED_PRIVATE_KEYS[5], provider)
		const sent = await wallet.sendTransaction({ to: recipient, value: 3n })
		expect(await provider.getTransaction(sent.hash)).toMatchObject({
			from: wallet.address,
			value: 3n,
			blockNumber: null,
		})

		await provider.tevm.setAccount({ address: stranger, balance: 10n ** 18n })
		const { txHash } = await provider.tevm.call({ from: stranger, to: recipient, value: 1n, createTransaction: true })
		await expect(provider.getTransaction(txHash ?? '')).rejects.toThrow('Transaction not found')
		const pool = await (provider.tevm as unknown as Pick<TevmNode, 'getTxPool'>).getTxPool()
		expect(pool.getByHash(txHash ?? '')).not.toBeNull()
	})

	it.each(['auto', 'manual'] as const)('gives concurrent sends consecutive nonces (%s mining)', async (type) => {
		const provider = await createProvider(type)
		const twin = new TevmProvider(provider.tevm)
		onTestFinished(() => twin.destroy())
		// Two providers on one node, which is the documented way to share an EVM.
		const signers = await Promise.all([
			provider.getSigner(1),
			twin.getSigner(1),
			provider.getSigner(1),
			twin.getSigner(1),
		])
		const sent = await Promise.all(signers.map((signer) => signer.sendTransaction({ to: recipient, value: 1n })))
		if (type === 'manual') await provider.tevm.mine()

		expect(sent.map((transaction) => transaction.nonce).sort()).toEqual([0, 1, 2, 3])
		for (const transaction of sent) expect(await transaction.wait()).toMatchObject({ status: 1 })
		expect(await provider.getBalance(recipient)).toBe(4n)
	})

	it('signs messages and typed data exactly like a Wallet with the same key', async () => {
		const provider = await createProvider('auto')
		const signer = await provider.getSigner(2)
		const wallet = new Wallet(PREFUNDED_PRIVATE_KEYS[2])
		const domain = { name: 'Mail', version: '1', chainId: 900n, verifyingContract: recipient }
		const types = {
			Mail: [
				{ name: 'from', type: 'Person' },
				{ name: 'amounts', type: 'int256[]' },
			],
			Person: [{ name: 'wallet', type: 'address' }],
		}
		const value = { from: { wallet: stranger }, amounts: [-1n, 2n ** 200n] }

		const message = await signer.signMessage('hello')
		expect(message).toBe(await wallet.signMessage('hello'))
		expect(verifyMessage('hello', message)).toBe(signer.address)
		expect(await signer._legacySignMessage('hello')).toBe(message)

		const typed = await signer.signTypedData(domain, types, value)
		expect(typed).toBe(await wallet.signTypedData(domain, types, value))
		expect(verifyTypedData(domain, types, value, typed)).toBe(signer.address)
	})

	it('signs a transaction without sending it', async () => {
		const provider = await createProvider('auto')
		const signer = await provider.getSigner(1)
		const raw = await signer.signTransaction({ to: recipient, value: 7n })
		expect(Transaction.from(raw)).toMatchObject({
			from: signer.address,
			to: recipient,
			value: 7n,
			nonce: 0,
			chainId: 900n,
		})
		expect(await provider.getBlockNumber()).toBe(0)

		await (await provider.broadcastTransaction(raw)).wait()
		expect(await provider.getBalance(recipient)).toBe(7n)
	})

	it('serves the injected-wallet flow through BrowserProvider', async () => {
		const browser = new BrowserProvider(await createProvider('auto'))
		onTestFinished(() => browser.destroy())
		expect(await browser.send('eth_requestAccounts', [])).toEqual(addresses)
		const signer = await browser.getSigner()
		const receipt = await (await signer.sendTransaction({ to: recipient, value: 1n })).wait()
		expect(receipt).toMatchObject({ status: 1, from: addresses[0] })
	})

	it('answers a batch like single payloads and forwards the rest of it', async () => {
		const provider = await createProvider('auto')
		const batch: JsonRpcPayload[] = [
			{ jsonrpc: '2.0', id: 1, method: 'eth_accounts', params: [] },
			{ jsonrpc: '2.0', id: 2, method: 'eth_chainId', params: [] },
			{ jsonrpc: '2.0', id: 3, method: 'personal_sign', params: ['0x1234', addresses[0]] },
			{ jsonrpc: '2.0', id: 4, method: 'personal_sign', params: ['0x1234', stranger] },
		]
		const responses = await provider._send(batch)
		expect(responses).toHaveLength(batch.length)
		for (const payload of batch) {
			expect(responses.filter((response) => response.id === payload.id)).toEqual(await provider._send(payload))
		}
	})
})

describe('requests the development accounts must not answer', () => {
	it('has no signer for an unknown index or address, impersonated or not', async () => {
		const provider = await createProvider('auto')
		await expect(provider.getSigner(addresses.length)).rejects.toThrow('no such account')
		await expect(provider.getSigner(stranger)).rejects.toThrow('invalid account')
		await provider.send('anvil_impersonateAccount', [stranger])
		await expect(provider.getSigner(stranger)).rejects.toThrow('invalid account')
	})

	it.each([
		['personal_sign', ['0x00', stranger]],
		['eth_sign', [stranger, '0x00']],
		['eth_signTypedData_v4', [stranger, '{}']],
		['eth_signTransaction', [{ from: stranger, to: recipient }]],
		['personal_sign', []],
		['personal_sign', ['0x00', { toString: '', valueOf: '' }]],
		['eth_signTransaction', [{ from: addresses[0], blobVersionedHashes: [`0x01${'00'.repeat(31)}`] }]],
		['eth_signTransaction', [{ from: addresses[0], authorizationList: [{}] }]],
	])('rejects %s %j with invalid params and never returns a signature', async (method, params) => {
		const provider = await createProvider('auto')
		await expect(provider.send(method, params)).rejects.toMatchObject({ error: { code: -32602 } })
	})

	it('reports the error the node chose when gas estimation reverts, and mines nothing', async () => {
		const provider = await createProvider('auto')
		await provider.tevm.setAccount({ address: stranger, deployedBytecode: '0x5f5ffd' })
		const call = { from: addresses[0], to: stranger }
		const estimate = await provider.send('eth_estimateGas', [call]).catch((error) => error.info.error)
		expect(estimate.message).toMatch(/revert/)
		await expect(provider.send('eth_sendTransaction', [call])).rejects.toMatchObject({
			error: { code: estimate.code, message: estimate.message },
		})
		expect(await provider.getBlockNumber()).toBe(0)
	})

	it('rejects a transaction for another chain and keeps sending afterwards', async () => {
		const provider = await createProvider('auto')
		const signer = await provider.getSigner()
		await expect(signer.sendTransaction({ to: recipient, chainId: 1n })).rejects.toMatchObject({
			error: { code: -32000, message: expect.stringContaining('chainId mismatch') },
		})
		expect((await signer.sendTransaction({ to: recipient, value: 1n })).nonce).toBe(0)
	})

	it('forwards eth_sendTransaction from any other sender to the node untouched', async () => {
		const provider = await createProvider('auto')
		await provider.tevm.setAccount({ address: stranger, balance: 10n ** 18n })
		const seen: unknown[] = []
		const recording = new TevmProvider({
			send: (payload: never) => {
				seen.push(payload)
				return provider.tevm.send(payload)
			},
			sendBulk: provider.tevm.sendBulk,
		} as never)
		onTestFinished(() => recording.destroy())
		const payload = {
			jsonrpc: '2.0',
			id: 7,
			method: 'eth_sendTransaction',
			params: [{ from: stranger, to: recipient, value: '0x1' }],
		} as const
		const [response] = await recording._send(payload as never)
		expect(response).toMatchObject({ id: 7, result: expect.stringMatching(/^0x[0-9a-f]{64}$/) })
		expect(seen.filter((entry) => entry === payload)).toHaveLength(1)
		expect(await provider.getBalance(recipient)).toBe(1n)
	})

	it('leaves every account method to a node that manages its own accounts', async () => {
		const seen: string[] = []
		const provider = new TevmProvider({
			send: async ({ id, method }: JsonRpcPayload) => {
				seen.push(method)
				const answers: Record<string, unknown> = { eth_chainId: '0x1', eth_accounts: [stranger] }
				return { jsonrpc: '2.0', id, result: answers[method] ?? `node:${method}` }
			},
			sendBulk: async () => [],
		} as never)
		onTestFinished(() => provider.destroy())
		expect((await provider.getSigner()).address).toBe(stranger)
		await expect(provider.getSigner(addresses[0])).rejects.toThrow('invalid account')
		expect(await provider.send('personal_sign', ['0x00', addresses[0]])).toBe('node:personal_sign')
		expect(await provider.send('eth_sendTransaction', [{ from: addresses[0] }])).toBe('node:eth_sendTransaction')
		expect(await provider.send('eth_getTransactionByHash', ['0x00'])).toBe('node:eth_getTransactionByHash')
		expect(seen).not.toContain('eth_sendRawTransaction')
	})

	it('keeps provider.tevm as the unextended node', async () => {
		const provider = await createProvider('auto')
		const response = await provider.tevm.send({ jsonrpc: '2.0', id: 1, method: 'eth_accounts', params: [] } as never)
		expect(response).toMatchObject({ error: { code: -32601 } })
	})
})
