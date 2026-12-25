// Engineering video evidence: follow one provider.getBalance() through TevmProvider and time each hop.
//   node experiments/videos/tevm-ethers/examples/trace-request.mjs [samples] > trace.json
import { SimpleContract } from '@tevm/contract'
import { TevmProvider } from '@tevm/ethers'
import { Interface } from 'ethers'

const samples = Number(process.argv[2] ?? 400)
const warmup = 50
const address = `0x${'42'.repeat(20)}`
const target = `0x${'43'.repeat(20)}`
const provider = await TevmProvider.createMemoryProvider({})
await provider.tevm.setAccount({ address, balance: 42n })
await provider.tevm.setAccount({ address: target, deployedBytecode: SimpleContract.deployedBytecode })
const iface = new Interface(SimpleContract.abi)

// Observe the two boundaries this package owns: ethers -> _send, and _send -> node.send.
let marks
let last
const originalSend = provider._send
const node = provider.tevm
const originalNodeSend = node.send
provider._send = async (payload) => {
	marks.enterSend = performance.now()
	const response = await originalSend(payload)
	marks.exitSend = performance.now()
	last = { payload, response }
	return response
}
provider.tevm = {
	...node,
	send: async (request) => {
		marks.enterNode = performance.now()
		try {
			return await originalNodeSend(request)
		} finally {
			marks.exitNode = performance.now()
		}
	},
}

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]
const measure = async (run) => {
	const rows = []
	for (let i = 0; i < samples + warmup; i++) {
		marks = {}
		const start = performance.now()
		await run()
		const end = performance.now()
		if (i < warmup) continue
		rows.push({
			queue: marks.enterSend - start,
			adapter: marks.enterNode - marks.enterSend + (marks.exitSend - marks.exitNode),
			node: marks.exitNode - marks.enterNode,
			route: end - marks.exitSend,
			total: end - start,
		})
	}
	return Object.fromEntries(
		Object.keys(rows[0]).map((k) => [k, Number((median(rows.map((r) => r[k])) * 1000).toFixed(1))]),
	)
}

// The first request also triggers ethers' one-time network detection; warm-up absorbs it.
const balance = await measure(() => provider.getBalance(address))
const okTrace = structuredClone(last)
const call = await measure(() => provider.call({ to: target, data: iface.encodeFunctionData('get') }))
marks = {}
const rejection = await provider.send('eth_getBalance', []).then(
	() => {
		throw new Error('expected a rejection')
	},
	(error) => ({ code: error.code, rpcCode: error.error?.code, method: error.payload?.method }),
)
const failTrace = structuredClone(last)
marks = {}
const value = await provider.getBalance(address)
const report = {
	node: process.version,
	samples,
	unit: 'microseconds, median of each stage',
	getBalance: { stages: balance, payload: okTrace.payload, response: okTrace.response, value: `${value}n` },
	call: { stages: call },
	fault: {
		payload: failTrace.payload,
		response: failTrace.response,
		rejection,
		nextRequest: await provider.send('eth_chainId', []),
	},
}
console.log(JSON.stringify(report, null, 1))
provider.destroy()
process.exit(0)
