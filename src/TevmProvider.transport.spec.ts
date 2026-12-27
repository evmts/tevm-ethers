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
