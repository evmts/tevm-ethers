import { EventLog, id, type JsonRpcPayload, Log, toBeHex, toQuantity, UndecodedEventLog } from 'ethers'
import { afterEach, expect, it } from 'vitest'
import { Contract } from './contract/Contract.js'
import { TevmProvider } from './TevmProvider.js'

const word = (digit: string) => `0x${digit.repeat(64)}`
const [a, b, c, d] = [word('a'), word('b'), word('c'), word('d')] as const
const address = `0x${'11'.repeat(20)}`
const other = `0x${'22'.repeat(20)}`
const bounds = { fromBlock: 1, toBlock: 2 }
function row(topics: string[], index = 0) {
	return {
		address,
		topics,
		logIndex: toQuantity(index),
		transactionIndex: '0x2',
		blockNumber: '0x1',
		blockHash: word('1'),
		transactionHash: word('2'),
		data: '0x1234',
		removed: false,
	}
}
const providers: TevmProvider[] = []
afterEach(() => {
	for (const provider of providers.splice(0)) provider.destroy()
})

// Tevm can send back a superset of the matches. Capture its candidate query
// separately from the logs accepted by the provider's local filter.
function candidates(...logs: ReturnType<typeof row>[]) {
	const queries: unknown[] = []
	const provider = new TevmProvider({
		send: async ({ method, id, params }: JsonRpcPayload) => {
			if (method === 'eth_chainId') return { id, result: '0x384' }
			if (method !== 'eth_getLogs') throw new Error(method)
			queries.push(params)
			return { id, result: logs }
		},
		sendBulk: async () => [],
	} as never)
	providers.push(provider)
	return { provider, queries }
}

it('keeps both decoded and malformed matches in a named event query', async () => {
	const abi = [{ type: 'event', name: 'Changed', inputs: [{ name: 'value', type: 'uint256' }] }] as const
	const topics = [id('Changed(uint256)')]
	const { provider } = candidates({ ...row(topics), data: toBeHex(42, 32) }, row(topics, 1))
	const contract = new Contract(address, abi, provider)
	const logs = await contract.queryFilter('Changed', 1, 2)
	expect(logs).toHaveLength(2)
	const [valid, malformed] = logs
	if (!(valid instanceof EventLog) || !(malformed instanceof UndecodedEventLog)) throw new Error('Unexpected log types')
	expect(valid.args.value).toBe(42n)
	expect(malformed.error).toBeInstanceOf(Error)
	expect(malformed.data).toBe('0x1234')
	expect(malformed).not.toHaveProperty('args')
})

it('retains anonymous logs with no indexed fields when topics are omitted', async () => {
	const { provider, queries } = candidates(row([]), row([a], 1))
	const logs = await provider.getLogs({ address })
	expect(logs.map((log) => log.index)).toEqual([0, 1])
	expect(queries).toEqual([[{ address }]])
})

it('an all-wildcard filter still imposes a minimum topic count', async () => {
	const { provider, queries } = candidates(row([]), row([a], 1), row([a, b], 2), row([a, b, c], 3))
	const logs = await provider.getLogs({ ...bounds, topics: [null, null] })
	expect(logs.map((log) => log.index)).toEqual([2, 3])
	expect(queries).toEqual([[{ fromBlock: '0x1', toBlock: '0x2' }]])
})

it('rejects candidates with a wrong first position even when every later topic matches', async () => {
	const { provider } = candidates(row([b, b, c]), row([a, b, c], 1))
	expect((await provider.getLogs({ topics: [a, b, c] })).map((log) => log.index)).toEqual([1])
})

it('checks intermediate concrete positions when the backend checks only the signature', async () => {
	const { provider } = candidates(row([a, c, c]), row([a, b, c], 1))
	expect((await provider.getLogs({ topics: [a, b, c] })).map((log) => log.index)).toEqual([1])
})

it('matches alternatives independently at each indexed position', async () => {
	const { provider } = candidates(row([a, b]), row([b, c], 1), row([c, a], 2), row([a, a], 3))
	const logs = await provider.getLogs({
		topics: [
			[a, b],
			[b, c],
		],
	})
	expect(logs.map((log) => log.index)).toEqual([0, 1])
})

it('an empty alternatives list permits any existing topic but keeps later OR constraints', async () => {
	const { provider } = candidates(row([a, b]), row([a, b, c], 1), row([a, a, d], 2), row([a, c, b], 3))
	const logs = await provider.getLogs({ topics: [a, [], [c, d]] })
	expect(logs.map((log) => log.index)).toEqual([1, 2])
})

it('forwards an OR prefix only up to the first gap even when more gaps follow', async () => {
	const { provider, queries } = candidates(row([b, c, a, d]), row([a, c, a, b], 1))
	const logs = await provider.getLogs({ topics: [[a, b], null, [], d] })
	expect(queries).toEqual([[{ topics: [[a, b]] }]])
	expect(logs.map((log) => log.index)).toEqual([0])
})

it('normalizes upper-case alternatives without changing the supplied list', async () => {
	const { provider, queries } = candidates(row([a, b]))
	const alternatives = [word('B'), word('C')]
	const logs = await provider.getLogs({ topics: [word('A'), alternatives] })
	expect(logs).toHaveLength(1)
	expect(queries).toEqual([[{ topics: [a, [b, c]] }]])
	expect(alternatives).toEqual([word('B'), word('C')])
})

it('matching repeated alternatives does not multiply a candidate', async () => {
	const { provider } = candidates(row([a, b]))
	const logs = await provider.getLogs({ topics: [null, [b, b, word('B')]] })
	expect(logs).toHaveLength(1)
})

it('preserves backend order and repeated records without sorting by log index', async () => {
	const repeated = row([a, b], 7)
	const { provider } = candidates(repeated, row([c, d], 2), row([a, b], 1), repeated)
	expect((await provider.getLogs({ topics: [null, b] })).map((log) => log.index)).toEqual([7, 1, 7])
})

it('keeps additional indexed topics when a shorter filter matches', async () => {
	const { provider } = candidates(row([a, b, c, d]))
	const [log] = await provider.getLogs({ topics: [a] })
	expect(log?.topics).toEqual([a, b, c, d])
})

it('returns ethers Log objects linked to the originating provider after trimming', async () => {
	const { provider } = candidates(row([a, b, c], 5))
	const [log] = await provider.getLogs({ topics: [a, null, c] })
	expect(log).toBeInstanceOf(Log)
	expect(log?.provider).toBe(provider)
	expect(log).toMatchObject({ index: 5, transactionIndex: 2, blockNumber: 1, data: '0x1234', address })
})

it('retains a removed flag on matching reorganization records', async () => {
	const { provider } = candidates({ ...row([a, b]), removed: true }, row([a, c], 1))
	const [log] = await provider.getLogs({ topics: [null, b] })
	expect(log?.removed).toBe(true)
})

it('preserves all emitting addresses when dropping a wildcard-leading topic query', async () => {
	const { provider, queries } = candidates()
	const addresses = [other, address]
	await provider.getLogs({ address: addresses, topics: [null, b] })
	expect(queries).toEqual([[{ address: [address, other] }]])
	expect(addresses).toEqual([other, address])
})

it('resolves an addressable filter while retaining a concrete topic prefix', async () => {
	const { provider, queries } = candidates(row([a, b]))
	const logs = await provider.getLogs({ address: { getAddress: async () => address }, topics: [a, null] })
	expect(queries).toEqual([[{ address, topics: [a] }]])
	expect(logs).toHaveLength(1)
})

it('address resolution failure rejects before calling eth_getLogs', async () => {
	const { provider, queries } = candidates()
	const failure = new Error('cannot resolve emitter')
	await expect(
		provider.getLogs({
			address: {
				getAddress: async () => {
					throw failure
				},
			},
			topics: [null, c],
		}),
	).rejects.toBe(failure)
	expect(queries).toHaveLength(0)
})

it('keeps named range endpoints while locally filtering a trailing constraint', async () => {
	const { provider, queries } = candidates(row([a, b]))
	await provider.getLogs({ fromBlock: 'safe', toBlock: 'finalized', topics: [null, b] })
	expect(queries).toEqual([[{ fromBlock: 'safe', toBlock: 'finalized' }]])
})

it('uses the requested block hash without adding default range endpoints', async () => {
	const { provider, queries } = candidates(row([a, b]))
	const blockHash = word('1')
	const logs = await provider.getLogs({ blockHash, topics: [null, b] })
	expect(queries).toEqual([[{ blockHash }]])
	expect(logs[0]?.blockHash).toBe(blockHash)
})

it('concurrent filters sharing a concrete prefix keep independent suffix rules', async () => {
	const { provider, queries } = candidates(row([a, c, b]), row([a, b, c], 1))
	const [left, right] = await Promise.all([
		provider.getLogs({ topics: [a, null, b] }),
		provider.getLogs({ topics: [a, null, c] }),
	])
	expect(left.map((log) => log.index)).toEqual([0])
	expect(right.map((log) => log.index)).toEqual([1])
	expect(queries).toHaveLength(2)
})

it('does not reuse stale results after matching backend data changes', async () => {
	const record = row([a, b])
	const { provider } = candidates(record)
	const filter = { topics: [null, b] }
	expect(await provider.getLogs(filter)).toHaveLength(1)
	record.topics = [a, c]
	expect(await provider.getLogs(filter)).toEqual([])
})

it('propagates malformed candidate log errors instead of returning an empty match', async () => {
	const { provider } = candidates({ ...row([a, c]), transactionHash: '0x12' })
	await expect(provider.getLogs({ topics: [null, b] })).rejects.toThrow()
})
