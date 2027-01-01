#!/usr/bin/env node
/**
 * Statistical adapter benchmark with a 0-tolerance parity gate.
 *
 * Every case pairs an operation through `@tevm/ethers` (the adapter) with the same operation
 * straight against the Tevm node or viem (the reference). The two must produce identical results
 * on every measured iteration; a single difference fails the run before any number is reported.
 *
 * Method:
 *   - Warm cases share one provider. Each round times a fixed batch of iterations per case and
 *     records the mean time per operation as one sample. Cases are interleaved round-robin and the
 *     starting case rotates every round, so drift (GC, JIT tiers, noisy neighbours) spreads evenly
 *     instead of landing on one case. The first rounds are discarded as warm-up.
 *   - Cold cases build a fresh node per sample and time construction plus the first request,
 *     interleaved the same way.
 *   - Reported per case: samples, min, median, p95, p99, IQR, mean. Percentiles use linear
 *     interpolation between order statistics.
 *
 *   node bench/stats.mjs [--rounds 40] [--warmup 5] [--cold 12] [--out bench/results/latest.json]
 *
 * No wall-clock threshold is enforced: timings are machine-specific. Correctness parity is.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import { tevmActions, tevmSend } from '@tevm/decorators'
import { createTevmNode } from '@tevm/node'
import { Contract as EthersContract } from 'ethers'
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem'
import { Contract, Interface, TevmProvider } from '../src/index.js'

const args = process.argv.slice(2)
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`)
	if (index < 0) return fallback
	const value = args[index + 1]
	if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`)
	return value
}
const count = (name, fallback, minimum) => {
	const value = Number(option(name, fallback))
	if (!Number.isInteger(value) || value < minimum) {
		throw new Error(`--${name} must be a whole number, ${minimum} or more`)
	}
	return value
}
const rounds = count('rounds', process.env.BENCH_ROUNDS ?? 40, 1)
const warmup = count('warmup', process.env.BENCH_WARMUP ?? 5, 0)
const coldSamples = count('cold', process.env.BENCH_COLD ?? 12, 1)
const out = option('out', '')

const address = '0x0000000000000000000000000000000000006001'
const holder = '0x0000000000000000000000000000000000006002'
const runtime = '0x602a60005260206000f3' // returns uint256(42) for any call
const answer = `0x${'0'.repeat(62)}2a`
const humanAbi = [
	'function answer() view returns (uint256)',
	'function transfer(address to, uint256 amount) returns (bool)',
]
const viemAbi = parseAbi(humanAbi)
const iface = new Interface(humanAbi)

const provider = await TevmProvider.createMemoryProvider()
await provider.tevm.setAccount({ address, balance: 42n, deployedBytecode: runtime })
const contract = new Contract(address, iface, provider)
const untyped = new EthersContract(address, humanAbi, provider)

let rpcId = 1_000_000
const direct = async (method, params) => {
	const response = await provider.tevm.send({ jsonrpc: '2.0', id: rpcId++, method, params })
	if ('error' in response) throw new Error(`direct ${method} failed: ${JSON.stringify(response.error)}`)
	return response.result
}
const batchOf = (count) =>
	Array.from({ length: count }, (_, index) => ({
		jsonrpc: '2.0',
		id: rpcId++,
		method: index % 2 ? 'eth_getBalance' : 'eth_chainId',
		params: index % 2 ? [address, 'latest'] : [],
	}))
const byId = (responses, requests) =>
	requests.map((request) => responses.find((response) => response.id === request.id)?.result)

/**
 * `adapter` and `reference` return a comparable value; `expected` is the known-good value both must equal.
 * @type {{ name: string, iterations: number, expected: unknown, adapter: () => Promise<unknown> | unknown, reference: () => Promise<unknown> | unknown, referenceLabel: string }[]}
 */
const warmCases = [
	{
		name: 'send eth_chainId',
		iterations: 20,
		expected: '0x384',
		adapter: () => provider.send('eth_chainId', []),
		reference: () => direct('eth_chainId', []),
		referenceLabel: 'tevm.send',
	},
	{
		name: 'request eth_chainId (EIP-1193)',
		iterations: 20,
		expected: '0x384',
		adapter: () => provider.request({ method: 'eth_chainId' }),
		reference: () => direct('eth_chainId', []),
		referenceLabel: 'tevm.send',
	},
	{
		name: 'getBlockNumber',
		iterations: 20,
		expected: 0,
		adapter: () => provider.getBlockNumber(),
		reference: async () => Number(await direct('eth_blockNumber', [])),
		referenceLabel: 'tevm.send',
	},
	{
		name: 'getBalance',
		iterations: 20,
		expected: 42n,
		adapter: () => provider.getBalance(address),
		reference: async () => BigInt(await direct('eth_getBalance', [address, 'latest'])),
		referenceLabel: 'tevm.send',
	},
	{
		name: 'call',
		iterations: 5,
		expected: answer,
		adapter: () => provider.call({ to: address }),
		reference: () => direct('eth_call', [{ to: address }, 'latest']),
		referenceLabel: 'tevm.send',
	},
	{
		name: 'Contract read (typed)',
		iterations: 5,
		expected: 42n,
		adapter: () => contract.getFunction('answer')(),
		reference: async () =>
			decodeFunctionResult({
				abi: viemAbi,
				functionName: 'answer',
				data: await direct('eth_call', [
					{ to: address, data: encodeFunctionData({ abi: viemAbi, functionName: 'answer' }) },
					'latest',
				]),
			}),
		referenceLabel: 'tevm.send + viem',
	},
	{
		name: 'Contract read (typed vs ethers.Contract)',
		iterations: 5,
		expected: 42n,
		adapter: () => contract.getFunction('answer')(),
		reference: () => untyped.getFunction('answer')(),
		referenceLabel: 'ethers.Contract',
	},
	{
		name: 'Interface encodeFunctionData',
		iterations: 500,
		expected: encodeFunctionData({ abi: viemAbi, functionName: 'transfer', args: [holder, 2n ** 200n + 7n] }),
		adapter: () => iface.encodeFunctionData('transfer', [holder, 2n ** 200n + 7n]),
		reference: () => encodeFunctionData({ abi: viemAbi, functionName: 'transfer', args: [holder, 2n ** 200n + 7n] }),
		referenceLabel: 'viem',
	},
	{
		name: 'Interface decodeFunctionResult',
		iterations: 500,
		expected: 42n,
		adapter: () => iface.decodeFunctionResult('answer', answer)[0],
		reference: () => decodeFunctionResult({ abi: viemAbi, functionName: 'answer', data: answer }),
		referenceLabel: 'viem',
	},
	{
		name: '_send batch of 8',
		iterations: 5,
		expected: ['0x384', '0x2a', '0x384', '0x2a', '0x384', '0x2a', '0x384', '0x2a'],
		adapter: async () => {
			const requests = batchOf(8)
			return byId(await provider._send(requests), requests)
		},
		reference: async () => {
			const requests = batchOf(8)
			const responses = []
			for (const request of requests) responses.push(...(await provider._send(request)))
			return byId(responses, requests)
		},
		referenceLabel: '8 single _send',
	},
]

const coldCases = [
	{
		name: 'cold start + first getBlockNumber',
		expected: 0,
		adapter: async () => {
			const fresh = await TevmProvider.createMemoryProvider()
			try {
				return await fresh.getBlockNumber()
			} finally {
				fresh.destroy()
			}
		},
		reference: async () => {
			const node = createTevmNode()
			await node.ready()
			const client = node.extend(tevmActions()).extend(tevmSend())
			const response = await client.send({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })
			return Number(response.result)
		},
		referenceLabel: 'createTevmNode + tevm.send',
	},
]

let parityChecks = 0
let parityFailures = 0
const verify = (label, value, expected) => {
	parityChecks++
	if (isDeepStrictEqual(value, expected)) return
	parityFailures++
	if (parityFailures <= 10) console.error(`PARITY FAILURE ${label}: got ${String(value)}, expected ${String(expected)}`)
}

/** Times `iterations` calls, verifies every result, and returns the mean nanoseconds per call. */
const timeBatch = async (label, operation, iterations, expected) => {
	const results = new Array(iterations)
	const start = performance.now()
	for (let i = 0; i < iterations; i++) results[i] = await operation()
	const elapsed = performance.now() - start
	for (const value of results) verify(label, value, expected)
	return (elapsed * 1e6) / iterations
}

const quantile = (sorted, q) => {
	const position = (sorted.length - 1) * q
	const low = Math.floor(position)
	const high = Math.ceil(position)
	return sorted[low] + (sorted[high] - sorted[low]) * (position - low)
}
const summarize = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	return {
		samples: sorted.length,
		min: sorted[0],
		median: quantile(sorted, 0.5),
		p95: quantile(sorted, 0.95),
		p99: quantile(sorted, 0.99),
		iqr: quantile(sorted, 0.75) - quantile(sorted, 0.25),
		mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
	}
}

const measure = async (cases, totalRounds, discard, iterationsOf) => {
	const lanes = cases.flatMap((entry) => [
		{ entry, side: 'adapter', samples: [] },
		{ entry, side: 'reference', samples: [] },
	])
	for (let round = 0; round < totalRounds; round++) {
		for (let offset = 0; offset < lanes.length; offset++) {
			const lane = lanes[(round + offset) % lanes.length]
			const sample = await timeBatch(
				`${lane.entry.name} [${lane.side}]`,
				lane.entry[lane.side],
				iterationsOf(lane.entry),
				lane.entry.expected,
			)
			if (round >= discard) lane.samples.push(sample)
		}
	}
	return cases.map((entry) => {
		const adapter = summarize(lanes.find((lane) => lane.entry === entry && lane.side === 'adapter').samples)
		const reference = summarize(lanes.find((lane) => lane.entry === entry && lane.side === 'reference').samples)
		return {
			name: entry.name,
			reference_label: entry.referenceLabel,
			iterations_per_sample: iterationsOf(entry),
			adapter,
			reference,
			median_ratio: adapter.median / reference.median,
		}
	})
}

// Parity before any timing: both sides of every case against the known-good value.
for (const entry of [...warmCases, ...coldCases]) {
	verify(`${entry.name} [adapter, pre-flight]`, await entry.adapter(), entry.expected)
	verify(`${entry.name} [reference, pre-flight]`, await entry.reference(), entry.expected)
}

const warm = await measure(warmCases, rounds + warmup, warmup, (entry) => entry.iterations)
const cold = await measure(coldCases, coldSamples + 1, 1, () => 1)
provider.destroy()

if (parityFailures > 0) {
	console.error(`BENCH_PARITY FAILED: ${parityFailures} of ${parityChecks} checks differ; no timing is reported`)
	process.exit(1)
}

const unit = (ns) => (ns >= 1e6 ? `${(ns / 1e6).toFixed(3)} ms` : `${(ns / 1e3).toFixed(2)} µs`)
const row = (cells) => `| ${cells.join(' | ')} |`
const table = [
	row(['Case', 'Side', 'Samples', 'Min', 'Median', 'p95', 'p99', 'IQR', 'Adapter / reference (median)']),
	row(['---', '---', '---:', '---:', '---:', '---:', '---:', '---:', '---:']),
]
for (const result of [...warm, ...cold]) {
	for (const side of ['adapter', 'reference']) {
		const stats = result[side]
		table.push(
			row([
				result.name,
				side === 'adapter' ? '@tevm/ethers' : result.reference_label,
				stats.samples,
				unit(stats.min),
				unit(stats.median),
				unit(stats.p95),
				unit(stats.p99),
				unit(stats.iqr),
				side === 'adapter' ? `${result.median_ratio.toFixed(2)}x` : '',
			]),
		)
	}
}
console.log(table.join('\n'))

const report = {
	node: process.version,
	platform: `${process.platform}-${process.arch}`,
	rounds,
	warmup_rounds: warmup,
	cold_samples: coldSamples,
	unit: 'nanoseconds per operation',
	parity_checks: parityChecks,
	parity_failures: parityFailures,
	warm,
	cold,
}
if (out) {
	const target = resolve(out)
	mkdirSync(dirname(target), { recursive: true })
	writeFileSync(target, `${JSON.stringify(report, null, '\t')}\n`)
}
console.log(
	`BENCH_PARITY cases=${warm.length + cold.length} checks=${parityChecks} failures=${parityFailures} rounds=${rounds} warmup=${warmup} cold_samples=${coldSamples} node=${process.version}`,
)
process.exit(parityFailures === 0 ? 0 : 1)
