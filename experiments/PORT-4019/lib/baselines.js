import { EthjsAddress } from '@tevm/utils'
import { getBytes, hexlify, toBeHex } from 'ethers'

/** Tevm's own `originalStorageCache.clear()` does nothing, so each cell gets a fresh cache for SSTORE gas. */
const freshOriginals = (state) => {
	const values = new Map()
	return {
		clear: () => values.clear(),
		get: async (address, key) => {
			const id = `${address}${hexlify(key)}`
			if (!values.has(id)) values.set(id, await state.getStorage(address, key))
			return values.get(id)
		},
	}
}

/** Intrinsic gas of a plain call: EthereumJS' `runCall` starts after it, a transaction pays it. */
export const intrinsicGas = (data) => data.reduce((gas, byte) => gas + (byte ? 16n : 4n), 21_000n)

const slotKey = (slot) => getBytes(toBeHex(slot, 32))

/** Expands axis values in the engine's order: the last axis varies fastest. */
export function* cells({ data, axes }) {
	const template = getBytes(data)
	const total = axes.reduce((n, axis) => n * axis.values.length, 1)
	for (let cell = 0; cell < total; cell++) {
		const calldata = template.slice()
		const storage = []
		let rest = cell
		for (const axis of axes.toReversed()) {
			const value = axis.values[rest % axis.values.length]
			rest = Math.floor(rest / axis.values.length)
			if ('offset' in axis) calldata.set(value, axis.offset)
			else storage.push({ ...axis, value })
		}
		yield { cell, calldata, storage }
	}
}

/**
 * Today: one request per cell through the published API. Calldata-only cells use ethers'
 * `provider.call`; cells with storage overrides need Tevm's own action, because ethers has no
 * override parameter. Tevm logs every override to stdout, which is muted so it is not timed.
 */
export const viaProvider = async (provider, { to, from, data, axes }, limit = Infinity) => {
	const { log } = console
	console.log = () => {}
	try {
		const out = []
		for (const { cell, calldata, storage } of cells({ data, axes })) {
			if (cell >= limit) break
			const call = { to, from, data: hexlify(calldata) }
			if (!storage.length) {
				out.push({ status: 'success', data: await provider.call(call) })
				continue
			}
			const stateOverrideSet = {}
			for (const { address, slot, value } of storage) {
				stateOverrideSet[address] ??= { stateDiff: {} }
				stateOverrideSet[address].stateDiff[toBeHex(slot, 32)] = hexlify(value)
			}
			const result = await provider.tevm.call({ ...call, stateOverrideSet, skipBalance: true, throwOnFail: false })
			out.push({
				status: result.errors ? 'failed' : 'success',
				data: result.rawData,
				executionGas: result.executionGasUsed,
			})
		}
		return out
	} finally {
		console.log = log
	}
}

/**
 * Best improvement on the current stack: copy the VM once, then run every cell on that copy with
 * EthereumJS, reverting between cells.
 */
export const viaSharedVm = async (provider, { to, from = `0x${'00'.repeat(20)}`, data, axes }, limit = Infinity) => {
	const live = await provider.tevm.getVm()
	const block = await live.blockchain.getCanonicalHeadBlock()
	const vm = await live.deepCopy()
	await vm.stateManager.setStateRoot(block.header.stateRoot)
	const { journal } = vm.evm
	const address = (hex) => new EthjsAddress(getBytes(hex))
	const out = []
	for (const { cell, calldata, storage } of cells({ data, axes })) {
		if (cell >= limit) break
		await journal.cleanup()
		await journal.checkpoint()
		for (const { address: target, slot, value } of storage) {
			await vm.stateManager.putStorage(address(target), slotKey(slot), value)
		}
		vm.stateManager.originalStorageCache = freshOriginals(vm.stateManager)
		for (const warm of [from, to, block.header.coinbase.toString()]) journal.addAlwaysWarmAddress(warm.toLowerCase())
		const { execResult } = await vm.evm.runCall({
			block,
			caller: address(from),
			origin: address(from),
			to: address(to),
			data: calldata,
			gasPrice: block.header.baseFeePerGas,
			gasLimit: block.header.gasLimit - intrinsicGas(calldata),
			skipBalance: true,
		})
		await journal.revert()
		out.push({
			status: execResult.exceptionError
				? execResult.exceptionError.error === 'revert'
					? 'revert'
					: 'halt'
				: 'success',
			data: hexlify(execResult.returnValue),
			executionGas: execResult.executionGasUsed,
		})
	}
	return out
}
