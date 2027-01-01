// node bench.mjs [--runs 20]: times the same work on three designs, checks the results match, and
// evaluates thresholds.json. Exits 1 when results differ, 0 otherwise; threshold failures are printed.
import { readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { performance } from 'node:perf_hooks'
import { gzipSync } from 'node:zlib'
import { AbiCoder, Interface, keccak256, toBeHex } from 'ethers'
import { TevmProvider } from '../../src/index.js'
import { viaProvider, viaSharedVm } from './lib/baselines.js'
import { createPoolProvider, DEPTH_SLOT, delayedUpstream, E18, fixture, pool, range, trader } from './lib/fixture.js'
import { Sweep, sweepMethod, word } from './lib/sweep.js'

const at = process.argv.indexOf('--runs')
const runs = at > 0 ? Number(process.argv[at + 1]) : 20
const limits = JSON.parse(readFileSync(new URL('thresholds.json', import.meta.url), 'utf8'))
const wasm = readFileSync(new URL('build/sweep.wasm', import.meta.url))
const iface = new Interface(fixture.abi)
const report = { node: process.version, cpu: cpus()[0].model, cores: cpus().length, runs }
let mismatched = 0

const time = async (work) => {
	const start = performance.now()
	const value = await work()
	return { ms: performance.now() - start, value }
}
const quantiles = (samples) => {
	const sorted = samples.toSorted((a, b) => a - b)
	const q = (p) => +sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(2)
	return { median: q(0.5), p95: q(0.95), max: q(1) }
}
const compare = (result, reference) => {
	let count = 0
	reference.forEach((expected, cell) => {
		if (result.status(cell) !== expected.status || result.data(cell) !== expected.data) count++
	})
	mismatched += count
	return { compared: reference.length, mismatches: count }
}

const { provider, contract } = await createPoolProvider()
const side = Math.sqrt(limits.gridCells)
const amounts = range(1n, 20_000n * E18, side)
const depths = range(5_000n, 20_000n, side)
const grid = {
	to: pool,
	from: trader,
	data: iface.encodeFunctionData('quote', [0n]),
	axes: [
		{ offset: 4, values: amounts.map((v) => word('uint256', v)) },
		{ address: pool, slot: DEPTH_SLOT, values: depths.map((v) => word('uint256', v)) },
	],
}
/** The whole user action: snapshot the node, encode, run, decode every number. */
const sweepGrid = async (node) => {
	const result = await sweepMethod(
		await Sweep.open(node),
		contract,
		'quote',
		[0n],
		[
			{ arg: 'amountIn', values: amounts },
			{ address: pool, slot: DEPTH_SLOT, values: depths },
		],
		{ from: trader },
	)
	let total = 0n
	for (let cell = 0; cell < result.cells; cell++) if (result.status(cell) === 'success') total += result.uint(cell)
	return { result, total }
}

// 1. The 100 x 100 what-if surface on an in-memory node.
{
	const first = await time(() => sweepGrid(provider))
	const samples = []
	for (let i = 0; i < runs; i++) samples.push((await time(() => sweepGrid(provider))).ms)
	await viaSharedVm(provider, grid, 500) // warm the JIT for EthereumJS too
	const shared = await time(() => viaSharedVm(provider, grid))
	await viaProvider(provider, grid, 20)
	const today = await time(() => viaProvider(provider, grid, 200))
	const candidate = quantiles(samples)
	report.grid = {
		cells: first.value.result.cells,
		candidateFirstMs: +first.ms.toFixed(1),
		candidateMs: candidate,
		sharedVmMs: +shared.ms.toFixed(1),
		todayMsPerCell: +(today.ms / today.value.length).toFixed(2),
		todayGridSecondsExtrapolated: +(((today.ms / today.value.length) * limits.gridCells) / 1000).toFixed(1),
		speedupOverSharedVm: +(shared.ms / candidate.median).toFixed(1),
		parityWithSharedVm: compare(first.value.result, shared.value),
		parityWithToday: compare(first.value.result, today.value),
	}
}

// 2. Adverse: a node that already holds 20,000 storage slots, because copying the node costs time.
{
	const { provider: large } = await createPoolProvider()
	for (let batch = 0; batch < 10; batch++) {
		const stateDiff = {}
		for (let i = 0; i < 2_000; i++) stateDiff[keccak256(toBeHex(batch * 2_000 + i, 32))] = toBeHex(i + 1, 32)
		await large.tevm.setAccount({ address: pool, stateDiff })
	}
	const samples = []
	for (let i = 0; i < Math.min(runs, 10); i++) samples.push((await time(() => sweepGrid(large))).ms)
	const today = await time(() => viaProvider(large, grid, 10))
	report.largeState = { slots: 20_000, candidateMs: quantiles(samples), todayMsPerCell: +(today.ms / 10).toFixed(2) }
	large.destroy()
}

// 3. Cold fork: balances of N holders behind a fixed upstream delay.
{
	const balanceSlot = (holder) => keccak256(AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [holder, 50n]))
	const holders = Array.from({ length: limits.forkHolders }, (_, i) => toBeHex(0x9000 + i, 20))
	const { provider: source } = await createPoolProvider()
	const balances = Object.fromEntries(holders.map((holder, i) => [balanceSlot(holder), toBeHex(i + 1, 32)]))
	const scenario = async (work) => {
		const { transport, stats } = await delayedUpstream(source, limits.forkUpstreamDelayMs, balances)
		const fork = await TevmProvider.createMemoryProvider({ fork: { transport, blockTag: 0n } })
		stats.requests = stats.peak = 0
		const { ms, value } = await time(() => work(fork))
		fork.destroy()
		value.forEach((balance, i) => {
			if (balance !== BigInt(i + 1)) mismatched++
		})
		return { ms: +ms.toFixed(1), upstreamRequests: stats.requests, peakConcurrency: stats.peak }
	}
	const candidate = []
	for (let i = 0; i < 5; i++) {
		candidate.push(
			await scenario(async (fork) => {
				const result = await sweepMethod(
					await Sweep.open(fork),
					contract,
					'balanceOf',
					[trader],
					[{ arg: 0, values: holders }],
				)
				return holders.map((_, i) => result.uint(i))
			}),
		)
	}
	report.fork = {
		holders: holders.length,
		upstreamDelayMs: limits.forkUpstreamDelayMs,
		candidate: candidate.toSorted((a, b) => a.ms - b.ms)[4],
		todayConcurrent: await scenario((fork) => {
			const token = contract.connect(fork)
			return Promise.all(holders.map((holder) => token.balanceOf(holder)))
		}),
		todayWithPrefetch: await scenario(async (fork) => {
			// What an expert can do today: read the slots by hand first. Needs the storage layout.
			await Promise.all(holders.map((holder) => fork.getStorage(pool, balanceSlot(holder))))
			const token = contract.connect(fork)
			return Promise.all(holders.map((holder) => token.balanceOf(holder)))
		}),
	}
	source.destroy()
}

report.wasm = { bytes: wasm.length, gzipBytes: gzipSync(wasm, { level: 9 }).length }
report.mismatches = mismatched
report.thresholds = {
	gridP95: report.grid.candidateMs.p95 <= limits.gridP95MsMax,
	speedup: report.grid.speedupOverSharedVm >= limits.minSpeedupOverBestCurrentStack,
	parity: mismatched <= limits.mismatchesMax,
	wasmSize: report.wasm.gzipBytes <= limits.wasmGzipBytesMax,
	forkCold: report.fork.candidate.ms <= limits.forkColdMsMax,
}
console.log(JSON.stringify(report, null, 2))
provider.destroy()
process.exitCode = mismatched ? 1 : 0
