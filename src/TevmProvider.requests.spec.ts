import type { JsonRpcPayload } from 'ethers'
import { afterEach, expect, it } from 'vitest'
import { TevmProvider } from './TevmProvider.js'

const address = '0x0000000000000000000000000000000000001234'
const hash = `0x${'12'.repeat(32)}`
const providers: TevmProvider[] = []
afterEach(() => {
	for (const provider of providers.splice(0)) provider.destroy()
})

function fixture(answer: (request: JsonRpcPayload) => unknown) {
	const requests: JsonRpcPayload[] = []
	const provider = new TevmProvider({
		send: async (request: JsonRpcPayload) => {
			const { method, id } = request
			if (method === 'eth_chainId') return { id, result: '0x384', jsonrpc: '2.0' }
			requests.push(request)
			return { id, result: await answer(request), jsonrpc: '2.0' }
		},
		sendBulk: () => {
			throw new Error('unexpected automatic batching')
		},
	} as never)
	providers.push(provider)
	return { provider, requests }
}

it('retains a direct transport with no object prototype', async () => {
	const node = Object.assign(Object.create(null), {
		send: async ({ id }: JsonRpcPayload) => ({ id, result: '0x384' }),
		sendBulk: async () => [],
	})
	const provider = new TevmProvider(node)
	providers.push(provider)
	expect(provider.tevm).toBe(node)
	expect((await provider.getNetwork()).chainId).toBe(900n)
})

it('propagates a wrapper getter failure without trying the outer transport', () => {
	const failure = new Error('node unavailable')
	const wrapper = {
		get tevm() {
			throw failure
		},
		send: () => undefined,
		sendBulk: () => [],
	}
	expect(() => new TevmProvider(wrapper as never)).toThrow(failure)
})

it('uses the inner transport when both inner and outer clients can send', async () => {
	const { provider: inner } = fixture(() => 'inner')
	const outer = new TevmProvider({ tevm: inner.tevm, send: () => ({ result: 'outer' }), sendBulk: () => [] } as never)
	providers.push(outer)
	expect(await outer.request({ method: 'custom' })).toBe('inner')
})

it('preserves a null result for a request with nested positional arguments', async () => {
	const { provider, requests } = fixture(() => null)
	await expect(provider.request({ method: 'custom', params: [['a', 'b'], null] })).resolves.toBeNull()
	expect(requests).toEqual([{ method: 'custom', id: expect.any(Number), jsonrpc: '2.0', params: [['a', 'b'], null] }])
})

it('does not reinterpret a result object containing an error key as an RPC failure', async () => {
	const result = { error: { code: 1 }, id: 17 }
	const { provider } = fixture(() => result)
	expect(await provider.send('custom', [])).toBe(result)
})

it('forwards frozen single payloads without rewriting ids or named params', async () => {
	const { provider, requests } = fixture(() => true)
	const payload = Object.freeze({
		method: 'custom',
		id: 42,
		jsonrpc: '2.0' as const,
		params: Object.freeze({ tag: 'latest' }),
	})
	expect(await provider._send(payload)).toEqual([{ id: 42, jsonrpc: '2.0', result: true }])
	expect(requests[0]).toBe(payload)
})

it('reports a thrown code even when the error has no message property', async () => {
	const { provider } = fixture(() => {
		throw { code: -32602, data: { path: 'options' } }
	})
	const [reply] = await provider._send({ id: 8, method: 'custom', params: [], jsonrpc: '2.0' })
	expect(reply).toMatchObject({
		id: 8,
		method: 'custom',
		error: { code: -32602, message: 'UnexpectedRequestError', data: { path: 'options' } },
	})
})

it('rejects EIP-1193 requests after destruction before reaching the transport', async () => {
	const { provider, requests } = fixture(() => true)
	await provider.getNetwork()
	provider.destroy()
	await expect(provider.request({ method: 'custom' })).rejects.toMatchObject({
		code: 'UNSUPPORTED_OPERATION',
		operation: 'custom',
	})
	expect(requests).toHaveLength(0)
})

it('destroying one wrapper does not close a sibling provider sharing its node', async () => {
	const { provider } = fixture(() => '0x2a')
	const reader = new TevmProvider(provider.tevm)
	providers.push(reader)
	await provider.getNetwork()
	provider.destroy()
	expect(await reader.getBlockNumber()).toBe(42)
})

it('preserves balances larger than the safe Javascript integer range', async () => {
	const { provider, requests } = fixture(() => '0x10000000000000001')
	expect(await provider.getBalance(address, 0)).toBe(2n ** 64n + 1n)
	expect(requests[0]).toMatchObject({ method: 'eth_getBalance', params: [address, '0x0'] })
})

it('rejects transaction counts that cannot be represented as an ethers number', async () => {
	const { provider } = fixture(() => '0x20000000000000')
	await expect(provider.getTransactionCount(address)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
})

it('converts relative block tags against the current head before reading code', async () => {
	const { provider, requests } = fixture(({ method }) => (method === 'eth_blockNumber' ? '0x10' : '0xABCD'))
	expect(await provider.getCode(address, -2)).toBe('0xabcd')
	expect(requests.map((r) => [r.method, r.params])).toEqual([
		['eth_blockNumber', []],
		['eth_getCode', [address, '0xe']],
	])
})

it('uses a quantity for a large storage slot but preserves a padded storage word', async () => {
	const { provider, requests } = fixture(() => hash)
	expect(await provider.getStorage(address, 1n << 80n, 'safe')).toBe(hash)
	expect(requests[0]).toMatchObject({
		method: 'eth_getStorageAt',
		params: [address, '0x100000000000000000000', 'safe'],
	})
})

it('does not cache a storage read after a rejected backend call', async () => {
	let attempts = 0
	const { provider } = fixture(() => {
		if (++attempts === 1) throw new Error('busy')
		return hash
	})
	await expect(provider.getStorage(address, 0)).rejects.toThrow()
	expect(await provider.getStorage(address, 0)).toBe(hash)
	expect(attempts).toBe(2)
})

it('routes a block hash to the hash lookup and requests full transactions', async () => {
	const { provider, requests } = fixture(() => null)
	expect(await provider.getBlock(hash, true)).toBeNull()
	expect(requests[0]).toMatchObject({ method: 'eth_getBlockByHash', params: [hash, true] })
})

it('resolves the earliest block as height zero without requesting transaction bodies', async () => {
	const { provider, requests } = fixture(() => null)
	expect(await provider.getBlock('earliest')).toBeNull()
	expect(requests[0]).toMatchObject({ method: 'eth_getBlockByNumber', params: ['0x0', false] })
})

it('distinguishes a pending receipt from an unknown transaction lookup', async () => {
	const { provider, requests } = fixture(() => null)
	expect(await provider.getTransactionReceipt(hash)).toBeNull()
	expect(await provider.getTransaction(hash)).toBeNull()
	expect(requests.map((r) => [r.method, r.params])).toEqual([
		['eth_getTransactionReceipt', [hash]],
		['eth_getTransactionByHash', [hash]],
	])
})

it('normalizes gas and value quantities separately from call data and block tag', async () => {
	const { provider, requests } = fixture(() => '0x00')
	const tx = Object.freeze({ to: address, gasLimit: 21000n, value: 0n, data: '0x00AB', blockTag: 32 })
	expect(await provider.call(tx)).toBe('0x00')
	expect(requests[0]).toMatchObject({
		method: 'eth_call',
		params: [{ to: address, gas: '0x5208', value: '0x0', data: '0x00ab' }, '0x20'],
	})
})

it('estimates a creation transaction without inventing a destination', async () => {
	const { provider, requests } = fixture(() => '0x186a0')
	expect(await provider.estimateGas({ data: '0x6000', from: address })).toBe(100000n)
	expect(requests[0]).toMatchObject({ method: 'eth_estimateGas', params: [{ from: address, data: '0x6000' }] })
})

it('preserves EIP-1559 fee fields without adding legacy gas price', async () => {
	const { provider, requests } = fixture(() => '0x')
	await provider.call({ to: address, type: 2, maxFeePerGas: 32n, maxPriorityFeePerGas: 1n })
	expect(requests[0]?.params).toEqual([
		{ to: address, type: '0x2', maxFeePerGas: '0x20', maxPriorityFeePerGas: '0x1' },
		'latest',
	])
})

it('rejects invalid block selectors without sending an account read', async () => {
	const { provider, requests } = fixture(() => '0x0')
	await expect(provider.getBalance(address, 'not-a-block')).rejects.toMatchObject({
		code: 'INVALID_ARGUMENT',
		argument: 'blockTag',
	})
	expect(requests).toHaveLength(0)
})
