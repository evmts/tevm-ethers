import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { AbiCoder, hexlify, Interface, keccak256, toBeHex } from 'ethers'
import { TevmProvider } from '../../src/index.js'
import { cells, intrinsicGas, viaProvider, viaSharedVm } from './lib/baselines.js'
import { createPoolProvider, DEPTH_SLOT, delayedUpstream, E18, fixture, pool, range, trader } from './lib/fixture.js'
import { Sweep, sweepMethod, word } from './lib/sweep.js'

const iface = new Interface(fixture.abi)
const balanceSlot = (holder) => keccak256(AbiCoder.defaultAbiCoder().encode(['address', 'uint256'], [holder, 50n]))

let provider
let contract
before(async () => {
	;({ provider, contract } = await createPoolProvider())
})
after(() => provider.destroy())

const sizes = (count) => range(1n, 60_000n * E18, count)
const depths = (count) => range(500n, 20_000n, count)
const gridOf = (amounts, depthValues) => ({
	to: pool,
	from: trader,
	data: iface.encodeFunctionData('quote', [0n]),
	axes: [
		{ offset: 4, values: amounts.map((v) => word('uint256', v)) },
		{ address: pool, slot: DEPTH_SLOT, values: depthValues.map((v) => word('uint256', v)) },
	],
})

/** Counts cells whose status, return data or execution gas differ from the EthereumJS result. */
const mismatches = (grid, result, reference) => {
	const inputs = [...cells(grid)]
	return reference.filter(
		(expected, cell) =>
			result.status(cell) !== expected.status ||
			result.data(cell) !== expected.data ||
			BigInt(result.gas[cell]) !== expected.executionGas + intrinsicGas(inputs[cell].calldata),
	).length
}

test('a 20 x 20 grid of quotes and custom-error reverts equals EthereumJS cell by cell', async () => {
	const grid = gridOf(sizes(20), depths(20))
	const result = await (await Sweep.open(provider)).run(grid)
	const reference = await viaSharedVm(provider, grid)
	assert.equal(result.cells, 400)
	assert.equal(mismatches(grid, result, reference), 0)
	const seen = new Set(reference.map((cell) => cell.status))
	assert.deepEqual([...seen].sort(), ['revert', 'success'])
	const reverted = reference.findIndex((cell) => cell.status === 'revert')
	assert.equal(iface.parseError(result.data(reverted)).name, 'TradeTooLarge')
	assert.throws(() => result.uint(reverted), /ended with revert/)
})

test('successful cells equal the published per-call API', async () => {
	const grid = gridOf(sizes(4).slice(0, 2), depths(3).slice(1))
	const result = await (await Sweep.open(provider)).run(grid)
	const reference = await viaProvider(provider, grid)
	assert.equal(reference.length, 4)
	reference.forEach((expected, cell) => {
		assert.equal(result.status(cell), expected.status)
		assert.equal(result.data(cell), expected.data)
	})
})

test('execution gas equals EthereumJS when only storage is swept', async () => {
	const grid = gridOf([1n], depths(25))
	grid.data = iface.encodeFunctionData('trade', [30_000n * E18, 0n])
	grid.axes.shift()
	const result = await (await Sweep.open(provider)).run(grid)
	const reference = await viaSharedVm(provider, grid)
	assert.equal(mismatches(grid, result, reference), 0)
	assert.ok(reference.some((cell) => cell.status === 'success'))
})

test('block environment, sender, account queries and precompiles agree', async () => {
	const sweep = await Sweep.open(provider)
	const result = await sweepMethod(sweep, contract, 'environment', [0n], [{ arg: 'salt', values: range(0n, 9n, 10) }], {
		from: trader,
	})
	for (let cell = 0; cell < 10; cell++) {
		const expected = await provider.call({
			to: pool,
			from: trader,
			data: iface.encodeFunctionData('environment', [cell]),
		})
		assert.equal(result.data(cell), expected)
	}
})

test('halts and out-of-gas are reported as halts', async () => {
	const sweep = await Sweep.open(provider)
	const burn = await sweep.run({ to: pool, data: iface.encodeFunctionData('burnAll'), axes: [] })
	assert.equal(burn.status(0), 'halt')
	const spin = await sweepMethod(sweep, contract, 'spin', [0n], [{ arg: 0, values: [10n, 100_000n] }], {
		gas: 100_000n,
	})
	assert.deepEqual([spin.status(0), spin.status(1)], ['success', 'halt'])
})

test('features outside the snapshot are flagged, never guessed', async () => {
	const sweep = await Sweep.open(provider)
	const hash = await sweepMethod(sweep, contract, 'oldBlockHash', [0n], [], {})
	assert.equal(hash.status(0), 'success') // block 0 has no ancestors, so the opcode is 0 by definition
	await provider.tevm.mine({ blockCount: 3 })
	const later = await sweepMethod(await Sweep.open(provider), contract, 'oldBlockHash', [2n], [], {})
	assert.equal(later.status(0), 'unsupported')
	assert.throws(() => later.uint(0), /unsupported/)
	// Tevm installs a custom precompile at 0x100 whose code only exists in JavaScript.
	const custom = await sweep.run({ to: toBeHex(0x100, 20), data: '0x', axes: [] })
	assert.equal(custom.status(0), 'unsupported')
})

test('a session is isolated from later writes; a new session sees them', async () => {
	const amount = 1_000n * E18
	const quote = async (sweep) => (await sweepMethod(sweep, contract, 'quote', [amount], [])).uint(0)
	const early = await Sweep.open(provider)
	const setDepth = (value) =>
		provider.tevm.setAccount({ address: pool, stateDiff: { [toBeHex(DEPTH_SLOT, 32)]: toBeHex(value, 32) } })
	const original = (await contract.quote(amount))[0]
	try {
		await setDepth(5_000n)
		// `early` loads this slot only now, after the write, and must still return the pinned value.
		assert.equal(await quote(early), original)
		const changed = (await contract.quote(amount))[0]
		assert.notEqual(changed, original)
		assert.equal(await quote(await Sweep.open(provider)), changed)
	} finally {
		await setDepth(10_000n)
	}
})

test('a fork sweep sees local writes and never reports placeholder state', async () => {
	const holders = Array.from({ length: 40 }, (_, i) => toBeHex(0x9000 + i, 20))
	const { provider: source } = await createPoolProvider()
	const balances = Object.fromEntries(holders.map((holder, i) => [balanceSlot(holder), toBeHex(i + 1, 32)]))
	const { transport } = await delayedUpstream(source, 1, balances)
	const fork = await TevmProvider.createMemoryProvider({ fork: { transport, blockTag: 0n } })
	await fork.tevm.setAccount({ address: pool, stateDiff: { [balanceSlot(holders[3])]: toBeHex(999, 32) } })
	const result = await sweepMethod(
		await Sweep.open(fork),
		contract,
		'balanceOf',
		[trader],
		[{ arg: 0, values: holders }],
	)
	assert.deepEqual(
		holders.map((_, i) => result.uint(i)),
		holders.map((_, i) => (i === 3 ? 999n : BigInt(i + 1))),
	)
	const quoted = await sweepMethod(await Sweep.open(fork), contract, 'quote', [50_000n * E18], [])
	assert.equal(
		quoted.data(0),
		await source.call({ to: pool, data: iface.encodeFunctionData('quote', [50_000n * E18]) }),
	)
	assert.ok(quoted.waves > 1)
	source.destroy()
	fork.destroy()
})

test('random bytecode agrees with EthereumJS on status, data and gas', async () => {
	const { provider: scratch } = await createPoolProvider()
	const random = mulberry32(4019)
	const address = toBeHex(0xf00d, 20)
	const slots = [0n, 1n, 2n]
	const seen = {}
	for (let round = 0; round < 150; round++) {
		const code = randomProgram(random)
		await scratch.tevm.setAccount({ address, deployedBytecode: code })
		const grid = {
			to: address,
			from: trader,
			data: hexlify(Uint8Array.from({ length: 64 }, () => Math.floor(random() * 256))),
			axes: [{ address, slot: slots[round % 3], values: [0n, 1n, 2n ** 256n - 1n].map((v) => word('uint256', v)) }],
		}
		const result = await (await Sweep.open(scratch)).run(grid)
		const reference = await viaSharedVm(scratch, grid)
		assert.equal(mismatches(grid, result, reference), 0, `round ${round}: ${code}`)
		for (const cell of reference) seen[cell.status] = (seen[cell.status] ?? 0) + 1
	}
	assert.ok(seen.success > 100 && seen.halt > 20, JSON.stringify(seen))
	scratch.destroy()
})

test('negative control: one wrong storage word is detected by the comparison', async () => {
	const { provider: wrong } = await createPoolProvider()
	await wrong.tevm.setAccount({ address: pool, stateDiff: { [toBeHex(26, 32)]: toBeHex(2_000n * E18 + 1n, 32) } })
	const grid = gridOf(range(1_000n * E18, 2_000n * E18, 5), depths(5))
	const result = await (await Sweep.open(wrong)).run(grid)
	assert.ok(mismatches(grid, result, await viaSharedVm(provider, grid)) > 0)
	wrong.destroy()
})

test('unsweepable input is rejected', async () => {
	const sweep = await Sweep.open(provider)
	await assert.rejects(sweepMethod(sweep, contract, 'nope', [], []), /Unknown method|no matching/)
	await assert.rejects(sweepMethod(sweep, contract, 'quote', [1n], [{ arg: 5, values: [1n] }]), /cannot be swept/)
	await assert.rejects(sweepMethod(sweep, contract, 'quote', [1n], [{ arg: 0, values: [] }]), /at least one value/)
	await assert.rejects(
		sweep.run({ to: pool, data: '0x', axes: [{ offset: 0, values: [word('uint256', 1n)] }] }),
		/outside calldata/,
	)
	await assert.rejects(Sweep.open({ tevm: {} }), /TevmProvider/)
})

/** Straight-line programs over arithmetic, memory, storage, hashing and logs, ending in RETURN. */
function randomProgram(random) {
	const pick = (list) => list[Math.floor(random() * list.length)]
	const push = () =>
		pick(['5f', '6001', '6002', '60ff', `7f${'ff'.repeat(32)}`, `7f80${'00'.repeat(31)}`, '5f35', '602035'])
	const binary = [
		'01',
		'02',
		'03',
		'04',
		'05',
		'06',
		'07',
		'0a',
		'0b',
		'10',
		'11',
		'12',
		'13',
		'14',
		'16',
		'17',
		'18',
		'1a',
		'1b',
		'1c',
		'1d',
	]
	const small = () => pick(['5f', '6001', '6002'])
	let code = push() + push() + push()
	let depth = 3
	for (let i = 0; i < 24; i++) {
		const kind = random()
		if (kind < 0.55 && depth >= 2) {
			code += pick(binary)
			depth--
		} else if (kind < 0.65) {
			code += `${small()}54` // SLOAD
			depth++
		} else if (kind < 0.75)
			code += `${push()}${small()}55` // SSTORE
		else if (kind < 0.83)
			code += `${push()}602052` // MSTORE
		else if (kind < 0.88) {
			code += '60405f20' // KECCAK256
			depth++
		} else if (kind < 0.92)
			code += '60205fa0' // LOG0
		else if (kind < 0.94)
			code += pick(['50505050505050505050', 'fe']) // underflow or INVALID
		else {
			code += push()
			depth++
		}
	}
	return `0x${code}5f5260405ff3`
}

function mulberry32(seed) {
	let a = seed
	return () => {
		a = (a + 0x6d2b79f5) | 0
		let t = Math.imul(a ^ (a >>> 15), 1 | a)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}
