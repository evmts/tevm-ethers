import { Interface, type JsonRpcPayload } from 'ethers'
import { expect, it } from 'vitest'
import { TevmProvider } from './TevmProvider.js'

const address = `0x${'11'.repeat(20)}`
const word = (value: string) => `0x${value.repeat(64)}`

it('keeps thrown RPC data for ethers to decode a revert reason', async () => {
	const data = new Interface([]).encodeErrorResult('Error', ['balance too low'])
	const provider = new TevmProvider({
		send: async ({ method, id }: JsonRpcPayload) => {
			if (method === 'eth_chainId') return { id, jsonrpc: '2.0', result: '0x1' }
			throw Object.assign(new Error('execution reverted'), { code: 3, data })
		},
		sendBulk: async () => [],
	} as never)
	try {
		await expect(provider._send({ method: 'eth_call', id: 7, jsonrpc: '2.0', params: [] })).resolves.toMatchObject([
			{ id: 7, error: { code: 3, message: 'execution reverted', data } },
		])
		await expect(provider.call({ to: address })).rejects.toMatchObject({
			code: 'CALL_EXCEPTION',
			data,
			reason: 'balance too low',
		})
	} finally {
		provider.destroy()
	}
})

it('accepts undefined JavaScript wildcards without losing later topic constraints', async () => {
	const provider = new TevmProvider({
		send: async ({ method, id }: JsonRpcPayload) => ({
			jsonrpc: '2.0',
			id,
			result:
				method === 'eth_chainId'
					? '0x1'
					: ['b', 'c'].map((last, index) => ({
							address,
							blockHash: word('1'),
							transactionHash: word('2'),
							blockNumber: '0x1',
							transactionIndex: '0x0',
							data: '0x',
							removed: false,
							logIndex: `0x${index}`,
							topics: [word('a'), word('b'), word(last)],
						})),
		}),
		sendBulk: async () => [],
	} as never)
	try {
		const sparse = new Array<string>(3)
		sparse[2] = word('b')
		expect((await provider.getLogs({ topics: sparse, fromBlock: 1, toBlock: 1 })).map((log) => log.index)).toEqual([0])
		for (const wildcard of [null, undefined]) {
			for (const topics of [
				[wildcard, word('b'), word('b')],
				[word('a'), wildcard, word('b')],
			]) {
				const logs = await provider.getLogs({ topics: topics as (string | null)[], fromBlock: 1, toBlock: 1 })
				expect(logs.map((log) => log.index)).toEqual([0])
			}
		}
	} finally {
		provider.destroy()
	}
})

const payload: JsonRpcPayload = { id: 0, jsonrpc: '2.0', method: 'example', params: [] }

function transport(
	single: (request: JsonRpcPayload) => unknown,
	bulk: (requests: JsonRpcPayload[]) => unknown = () => [],
) {
	return new TevmProvider({
		send: (request: JsonRpcPayload) =>
			request.method === 'eth_chainId' ? { id: request.id, jsonrpc: '2.0', result: '0x1' } : single(request),
		sendBulk: bulk,
	} as never)
}

it('reads a wrapper getter only at construction and keeps the original node', async ({ onTestFinished }) => {
	const node = {
		send: async ({ id }: JsonRpcPayload) => ({ id, jsonrpc: '2.0', result: '0x1' }),
		sendBulk: async () => [],
	}
	let reads = 0
	const provider = new TevmProvider({
		get tevm() {
			reads++
			return reads === 1 ? node : undefined
		},
		get send() {
			throw new Error('wrapper transport should be ignored')
		},
	} as never)
	onTestFinished(() => provider.destroy())
	expect(await provider.send('example', [])).toBe('0x1')
	expect(reads).toBe(1)
})

it('does not unwrap a second time when the inner client is invalid', () => {
	const node = { send: () => undefined, sendBulk: () => [] }
	expect(() => new TevmProvider({ tevm: { tevm: node } } as never)).toThrow(TypeError)
})

it('does not touch sendBulk when send is unusable', () => {
	const candidate = {
		send: null,
		get sendBulk() {
			throw new Error('unexpected read')
		},
	}
	expect(() => new TevmProvider(candidate as never)).toThrow(TypeError)
})

it('keeps the node receiver for both transport methods', async ({ onTestFinished }) => {
	const node = {
		value: '0x1',
		send({ id }: JsonRpcPayload) {
			return { id, result: this.value }
		},
		sendBulk() {
			return [{ id: 0, result: this.value }]
		},
	}
	const provider = new TevmProvider(node as never)
	onTestFinished(() => provider.destroy())
	expect(await provider._send(payload)).toEqual([{ id: 0, result: '0x1' }])
	expect(await provider._send([payload])).toEqual([{ id: 0, result: '0x1' }])
})

it('honors code zero, empty message and null error data', async ({ onTestFinished }) => {
	const error = { code: 0, message: '', data: null }
	const provider = transport(() => {
		throw error
	})
	onTestFinished(() => provider.destroy())
	expect(await provider._send(payload)).toStrictEqual([{ id: 0, method: 'example', jsonrpc: '2.0', error }])
})

it('omits undefined data and defaults only the missing error code', async ({ onTestFinished }) => {
	const provider = transport(() => Promise.reject({ code: null, message: 'failed', data: undefined }))
	onTestFinished(() => provider.destroy())
	expect(await provider._send(payload)).toStrictEqual([
		{ id: 0, method: 'example', jsonrpc: '2.0', error: { code: -32000, message: 'failed' } },
	])
})

it('does not rewrite an already framed backend error', async ({ onTestFinished }) => {
	const reply = { id: 0, jsonrpc: '2.0', error: { code: -32602, data: { offset: 2 } } }
	const provider = transport(() => reply)
	onTestFinished(() => provider.destroy())
	expect((await provider._send(payload))[0]).toBe(reply)
})

it('does not fabricate error data for a null rejection reason', async ({ onTestFinished }) => {
	const provider = transport(() => Promise.reject(null))
	onTestFinished(() => provider.destroy())
	expect(await provider._send(payload)).toStrictEqual([
		{ id: 0, method: 'example', jsonrpc: '2.0', error: { code: -32000, message: 'UnexpectedRequestError' } },
	])
})

it('forwards a singleton array intact to sendBulk', async ({ onTestFinished }) => {
	const batch = [payload]
	let sent: JsonRpcPayload[] | undefined
	const provider = transport(
		() => undefined,
		(requests) => {
			sent = requests
			return [{ id: 0, result: false }]
		},
	)
	onTestFinished(() => provider.destroy())
	expect(await provider._send(batch)).toEqual([{ id: 0, result: false }])
	expect(sent).toBe(batch)
})

it('propagates bulk failure without poisoning later single requests', async ({ onTestFinished }) => {
	const failed = new Error('batch unavailable')
	const provider = transport(
		({ id }) => ({ id, result: true }),
		() => Promise.reject(failed),
	)
	onTestFinished(() => provider.destroy())
	await expect(provider._send([payload])).rejects.toBe(failed)
	expect(await provider.request({ method: 'example' })).toBe(true)
})

it('passes named EIP-1193 parameters without converting them to an array', async ({ onTestFinished }) => {
	const provider = transport(({ id, params }) => ({ id, result: params }))
	onTestFinished(() => provider.destroy())
	const params = { filter: { address }, block: 'latest' }
	expect(await provider.request({ method: 'example', params })).toStrictEqual(params)
})

it('creates independent default parameter arrays for omitted EIP-1193 params', async ({ onTestFinished }) => {
	const provider = transport(({ id, params }) => ({ id, result: params }))
	onTestFinished(() => provider.destroy())
	const request = { method: 'example' }
	const [first, second] = await Promise.all([provider.request(request), provider.request(request)])
	expect(first).toEqual([])
	expect(second).toEqual([])
	expect(second).not.toBe(first)
})

it('preserves raw eth_getLogs wildcards when called through request', async ({ onTestFinished }) => {
	const provider = transport(({ id, params }) => ({ id, result: params }))
	onTestFinished(() => provider.destroy())
	const params = [{ topics: [null, [word('a'), word('b')]] }]
	expect(await provider.request({ method: 'eth_getLogs', params })).toStrictEqual(params)
})

it('keeps block hash and address when cutting a filter at an empty alternatives list', async ({ onTestFinished }) => {
	const queries: unknown[] = []
	const provider = transport(({ id, params }) => {
		queries.push(params)
		return { id, result: [] }
	})
	onTestFinished(() => provider.destroy())
	const topics = [word('a'), [], word('b')]
	const blockHash = word('1')
	await provider.getLogs({ blockHash, address, topics })
	expect(queries).toEqual([[{ blockHash, address, topics: [word('a')] }]])
	expect(topics).toEqual([word('a'), [], word('b')])
})

it('forwards every concrete position and preserves inclusive range endpoints', async ({ onTestFinished }) => {
	const queries: unknown[] = []
	const provider = transport(({ id, params }) => {
		queries.push(params)
		return { id, result: [] }
	})
	onTestFinished(() => provider.destroy())
	const topics = [word('a'), [word('b'), word('c')], word('d')]
	await provider.getLogs({ fromBlock: 15, toBlock: 16, topics })
	expect(queries).toEqual([[{ fromBlock: '0xf', toBlock: '0x10', topics }]])
})

it('rejects mixed block selectors before asking the node for logs', async ({ onTestFinished }) => {
	const queries: string[] = []
	const provider = transport(({ id, method }) => {
		queries.push(method)
		return { id, result: [] }
	})
	onTestFinished(() => provider.destroy())
	await expect(provider.getLogs({ blockHash: word('1'), fromBlock: 1, topics: [null] })).rejects.toThrow()
	expect(queries).toEqual([])
})
