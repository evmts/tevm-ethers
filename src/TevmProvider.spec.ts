import { createContract, ERC20 } from '@tevm/contract'
import { encodeDeployData, toHex } from '@tevm/utils'
import { BrowserProvider, type Eip1193Provider } from 'ethers'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest'
import { Interface } from './contract/index.js'
import { TevmProvider } from './TevmProvider.js'

describe(TevmProvider.name, () => {
	let provider: TevmProvider

	beforeEach(async () => {
		provider = await TevmProvider.createMemoryProvider({})
	})
	afterEach(() => provider?.destroy())

	it('should be able to use like a normal JsonRpcProvider', async () => {
		expect(await provider.send('eth_chainId', [])).toBe('0x384')
	})

	it('accepts EIP-1193 requests and works with BrowserProvider', async () => {
		expectTypeOf(provider).toExtend<Eip1193Provider>()
		expect(await provider.request({ method: 'eth_chainId' })).toBe('0x384')
		const browser = new BrowserProvider(provider)
		try {
			expect((await browser.getNetwork()).chainId).toBe(900n)
		} finally {
			browser.destroy()
		}
	})

	it('preserves results, error codes and request IDs in a JSON-RPC batch', async () => {
		const responses = await provider._send([
			{ jsonrpc: '2.0', id: 31, method: 'eth_chainId', params: [] },
			{ jsonrpc: '2.0', id: 42, method: 'missing', params: [] },
		])
		expect(responses).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ jsonrpc: '2.0', id: 31, result: '0x384' }),
				expect.objectContaining({ id: 42, error: expect.objectContaining({ code: -32601 }) }),
			]),
		)
		await expect(provider.request({ method: 'missing' })).rejects.toMatchObject({ error: { code: -32601 } })
	})

	it('rejects clients without the Tevm JSON-RPC transport', () => {
		expect(() => new TevmProvider(null as never)).toThrow(TypeError)
		expect(() => new TevmProvider(undefined as never)).toThrow(TypeError)
		expect(() => new TevmProvider({ tevm: {} } as never)).toThrow(TypeError)
		expect(() => new TevmProvider({ send: async () => ({}) } as never)).toThrow(TypeError)
	})

	it('rejects every primitive client with the documented TypeError', () => {
		const message = 'Expected a Tevm node extended with tevmActions() and tevmSend()'
		// Regression: truthy primitives used to reach the `in` operator and raise an engine-specific TypeError.
		for (const client of [1, 'tevm', true, 1n, Symbol('tevm'), 0, '', false, Number.NaN, null, undefined]) {
			expect(() => new TevmProvider(client as never)).toThrow(new TypeError(message))
		}
		expect(() => new TevmProvider({ tevm: 'node', send: async () => ({}), sendBulk: async () => [] } as never)).toThrow(
			new TypeError(message),
		)
	})

	it('accepts a callable client and a node inherited through the prototype chain', () => {
		const callable = Object.assign(() => undefined, { send: provider.tevm.send, sendBulk: provider.tevm.sendBulk })
		const inherited = Object.create({ tevm: provider.tevm })
		const fromCallable = new TevmProvider(callable as never)
		const fromInherited = new TevmProvider(inherited)
		try {
			expect(fromCallable.tevm).toBe(callable)
			expect(fromInherited.tevm).toBe(provider.tevm)
		} finally {
			fromCallable.destroy()
			fromInherited.destroy()
		}
	})

	it('sends every request as its own single payload and never caches a read', async () => {
		const methods: string[] = []
		let bulkCalls = 0
		const recording = new TevmProvider({
			send: async (request: { id: number; method: string }) => {
				methods.push(request.method)
				return provider.tevm.send(request as never)
			},
			sendBulk: async (requests: never[]) => {
				bulkCalls++
				return provider.tevm.sendBulk(requests)
			},
		} as never)
		const address = `0x${'55'.repeat(20)}` as const
		try {
			expect(
				await Promise.all([recording.getBlockNumber(), recording.getBlockNumber(), recording.getBalance(address)]),
			).toEqual([0, 0, 0n])
			await provider.tevm.setAccount({ address, balance: 9n })
			expect(await recording.getBalance(address)).toBe(9n)
			expect(bulkCalls).toBe(0)
			expect(methods.filter((method) => method === 'eth_blockNumber')).toHaveLength(2)
			expect(methods.filter((method) => method === 'eth_getBalance')).toHaveLength(2)
			expect(methods.filter((method) => method === 'eth_chainId')).toHaveLength(1)
		} finally {
			recording.destroy()
		}
	})

	it('returns a JSON-RPC error for a single payload whose handler throws, exactly as a batch does', async () => {
		// Regression: the node throws on invalid params for a single request but reports an error entry in a batch.
		const invalid = { jsonrpc: '2.0', id: 11, method: 'eth_getBalance', params: [] } as const
		const single = await provider._send(invalid)
		expect(single).toEqual([
			{ id: 11, method: 'eth_getBalance', jsonrpc: '2.0', error: { code: -32000, message: expect.any(String) } },
		])
		expect(await provider._send([invalid])).toEqual(single)
		await expect(provider.send('eth_getBalance', [])).rejects.toMatchObject({
			code: 'UNKNOWN_ERROR',
			error: { code: -32000 },
			payload: { method: 'eth_getBalance' },
		})
		expect(await provider.send('eth_chainId', [])).toBe('0x384')
	})

	it('forwards an empty batch and returns one array entry for a single payload', async () => {
		expect(await provider._send([])).toEqual([])
		const single = await provider._send({ jsonrpc: '2.0', id: 7, method: 'eth_chainId', params: [] })
		expect(single).toEqual([expect.objectContaining({ id: 7, result: '0x384' })])
	})

	it('shares EVM state when wrapping a client exposing a .tevm node', async () => {
		const wrapped = new TevmProvider({ tevm: provider.tevm })
		const address = `0x${'77'.repeat(20)}` as const
		try {
			await provider.tevm.setAccount({ address, balance: 12345n })
			expect(await wrapped.getBalance(address)).toBe(12345n)
		} finally {
			wrapped.destroy()
		}
	})

	describe('should be able to do tevm specific requests', () => {
		it('provider.send', async () => {
			expect(
				await provider.send('tevm_setAccount', [
					{
						address: `0x${'69'.repeat(20)}`,
						nonce: toHex(1n),
						balance: toHex(420n),
					},
				]),
			).toMatchObject({})
			expect(
				await provider.send('tevm_getAccount', [
					{
						address: `0x${'69'.repeat(20)}`,
					},
				]),
			).toMatchObject({
				address: '0x6969696969696969696969696969696969696969',
				balance: toHex(420n),
				deployedBytecode: '0x',
				nonce: toHex(1n),
				storageRoot: '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421',
				storage: undefined,
				codeHash: '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470',
				isContract: false,
				isEmpty: false,
			})
		}, 15_000)

		it('runs a contract against supplied bytecode', async () => {
			const result = await provider.tevm.contract(
				ERC20.withCode(encodeDeployData(ERC20.deploy('name', 'SYMBOL'))).read.balanceOf(`0x${'69'.repeat(20)}`),
			)
			expect(result).toMatchObject({
				executionGasUsed: 2851n,
				totalGasSpent: 24283n,
				createdAddresses: new Set(),
				data: 0n,
				logs: [],
				rawData: '0x0000000000000000000000000000000000000000000000000000000000000000',
				selfdestruct: new Set(),
			})
		}, 15_000)

		it('provider.tevm.setAccount', async () => {
			const result = await provider.tevm.setAccount({
				address: `0x${'69'.repeat(20)}`,
				balance: 420n,
			})
			if ('errors' in result || result.errors) {
				throw new Error('should not have errors')
			}
			expect(result).toMatchObject({})
		}, 15_000)

		it('provider.tevm.call', async () => {
			const daiContract = createContract({
				name: 'Dai',
				humanReadableAbi: ['function balanceOf(address account) public view returns (uint256)'],
			} as const)
			const iface = new Interface(daiContract.abi)
			const data = iface.encodeFunctionData('balanceOf', [`0x${'69'.repeat(20)}`]) as `0x${string}`
			const result = await provider.tevm.call({
				deployedBytecode: ERC20.deployedBytecode,
				data,
				caller: `0x${'69'.repeat(20)}`,
			})
			expect(result).toMatchObject({
				createdAddresses: new Set(),
				logs: [],
				rawData: '0x0000000000000000000000000000000000000000000000000000000000000000',
				selfdestruct: new Set(),
			})
			expect(result.executionGasUsed).toBeGreaterThan(0n)
			expect(result.totalGasSpent).toBeGreaterThan(0n)
		}, 15_000)

		it('provider.tevm.contract', async () => {
			const result = await provider.tevm.contract(
				ERC20.withCode(encodeDeployData(ERC20.deploy('name', 'SYMBOL'))).read.balanceOf(`0x${'69'.repeat(20)}`),
			)
			expect(result).toMatchObject({
				createdAddresses: new Set(),
				data: 0n,
				logs: [],
				rawData: '0x0000000000000000000000000000000000000000000000000000000000000000',
				selfdestruct: new Set(),
			})
			expect(result.executionGasUsed).toBeGreaterThan(0n)
			expect(result.totalGasSpent).toBeGreaterThan(0n)
		}, 15_000)
	})
})
