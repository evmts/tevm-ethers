import { readFile } from 'node:fs/promises'
import { AbiCoder, getBytes, hexlify, toBeHex } from 'ethers'

/** revm `SpecId` values for the hardforks whose parity is tested. */
const SPECS = { cancun: 11, prague: 12 }
/** EIPs Tevm always lists explicitly; every one is part of the hardforks above or has no call effect. */
const KNOWN_EIPS = new Set([1559, 2935, 4788, 4844, 4895])
export const STATUS = ['pending', 'success', 'revert', 'halt', 'unsupported', 'invalid']
const MISSING_RECORD = 53
const MAX_WAVES = 64

/** Growable big-endian byte writer for the engine's input buffer. */
class Writer {
	#bytes = new Uint8Array(1024)
	#view = new DataView(this.#bytes.buffer)
	#length = 0
	#reserve(count) {
		if (this.#length + count > this.#bytes.length) {
			const next = new Uint8Array(Math.max(this.#bytes.length * 2, this.#length + count))
			next.set(this.#bytes)
			this.#bytes = next
			this.#view = new DataView(next.buffer)
		}
		const at = this.#length
		this.#length += count
		return at
	}
	u8(value) {
		const at = this.#reserve(1)
		this.#bytes[at] = value
		return this
	}
	u32(value) {
		const at = this.#reserve(4)
		this.#view.setUint32(at, value)
		return this
	}
	u64(value) {
		const at = this.#reserve(8)
		this.#view.setBigUint64(at, BigInt(value))
		return this
	}
	raw(bytes) {
		const at = this.#reserve(bytes.length)
		this.#bytes.set(bytes, at)
		return this
	}
	word(value) {
		return this.raw(getBytes(toBeHex(value, 32)))
	}
	address(value) {
		const bytes = getBytes(value)
		if (bytes.length !== 20) throw new TypeError(`Expected an address, got ${value}`)
		return this.raw(bytes)
	}
	get bytes() {
		return this.#bytes.subarray(0, this.#length)
	}
}

let compiled
const compile = () => {
	compiled ??= readFile(new URL('../build/sweep.wasm', import.meta.url)).then((bytes) => WebAssembly.compile(bytes))
	return compiled
}

/**
 * A what-if session over one immutable snapshot of a Tevm node.
 *
 * `Sweep.open(provider)` pins the node's latest block and state. Later writes to the node are not
 * visible; open another session to see them. Works for in-memory and forked nodes: local writes and
 * the fork cache are read through Tevm's own state manager.
 */
export class Sweep {
	#wasm
	#state
	#block
	#Address
	#busy = false

	constructor(wasm, state, block) {
		this.#wasm = wasm
		this.#state = state
		this.#block = block
		this.#Address = block.coinbase.constructor
	}

	/** @param {import('../../../src/index.js').TevmProvider} provider */
	static async open(provider) {
		if (typeof provider?.tevm?.getVm !== 'function') throw new TypeError('Sweep needs a TevmProvider over a Tevm node')
		const live = await provider.tevm.getVm()
		const common = live.common.ethjsCommon
		const spec = SPECS[common.hardfork()]
		if (spec === undefined) throw new Error(`Hardfork ${common.hardfork()} is not supported`)
		const unknown = common.eips().filter((eip) => !KNOWN_EIPS.has(eip))
		if (unknown.length) throw new Error(`EIPs ${unknown.join(', ')} are not supported`)
		const block = (await live.blockchain.getCanonicalHeadBlock()).header
		// The same view eth_call uses: a copy of the node's state at the latest block's root.
		const vm = await live.deepCopy()
		if (!(await vm.stateManager.hasStateRoot(block.stateRoot)))
			throw new Error('State of the latest block is unavailable')
		await vm.stateManager.setStateRoot(block.stateRoot)

		const { exports } = await WebAssembly.instantiate(await compile(), {})
		const sweep = new Sweep(exports, vm.stateManager, block)
		const forbidden = (live.evm._customPrecompiles ?? []).map((precompile) => precompile.address.bytes)
		const w = new Writer().u8(spec).u64(common.chainId()).word(block.number).word(block.timestamp)
		w.u64(block.gasLimit)
			.u64(block.baseFeePerGas ?? 0n)
			.raw(block.coinbase.bytes)
			.raw(block.prevRandao)
		w.u64(block.excessBlobGas ?? 0n)
			.u64(block.getBlobGasPrice())
			.u32(forbidden.length)
		for (const address of forbidden) w.raw(address)
		sweep.#write(w)
		if (exports.open() !== 1) throw new Error('The engine rejected the hardfork')
		return sweep
	}

	#write(writer) {
		const bytes = writer.bytes
		// `input` may grow memory, so take the view only afterwards.
		const at = this.#wasm.input(bytes.length)
		new Uint8Array(this.#wasm.memory.buffer, at, bytes.length).set(bytes)
	}

	async #supply(length) {
		const missing = new Uint8Array(this.#wasm.memory.buffer, this.#wasm.missing_ptr(), length).slice()
		const accounts = new Map()
		const slots = []
		for (let at = 0; at < length; at += MISSING_RECORD) {
			const address = missing.subarray(at + 1, at + 21)
			if (missing[at] === 1) slots.push({ address, slot: missing.subarray(at + 21, at + MISSING_RECORD) })
			else accounts.set(hexlify(address), address)
		}
		// Tevm looks up the account before a slot, so accounts go first and slots then cost one read each.
		const [loaded, values] = [
			await Promise.all(
				[...accounts.values()].map(async (bytes) => {
					const address = new this.#Address(bytes)
					const account = await this.#state.getAccount(address)
					const code = account?.isContract() ? await this.#state.getCode(address) : new Uint8Array()
					return { bytes, account, code }
				}),
			),
			await Promise.all(slots.map(({ address, slot }) => this.#state.getStorage(new this.#Address(address), slot))),
		]
		const w = new Writer()
		for (const { bytes, account, code } of loaded) {
			w.u8(account ? 1 : 0).raw(bytes)
			if (account) w.u64(account.nonce).word(account.balance).u32(code.length).raw(code)
		}
		slots.forEach(({ address, slot }, i) => {
			w.u8(2)
				.raw(address)
				.raw(slot)
				.raw(new Uint8Array(32 - values[i].length))
				.raw(values[i])
		})
		this.#write(w)
		this.#wasm.supply()
	}

	/**
	 * Evaluates one call for every combination of the axis values.
	 *
	 * @param {object} grid
	 * @param {string} grid.to
	 * @param {string} grid.data Calldata template.
	 * @param {string} [grid.from]
	 * @param {bigint} [grid.value]
	 * @param {bigint} [grid.gas]
	 * @param {Array<{ offset: number, values: Uint8Array[] } | { address: string, slot: bigint, values: Uint8Array[] }>} grid.axes
	 *   32-byte values written at a calldata byte offset or into a storage slot. The last axis varies fastest.
	 */
	async run({ to, data, from = `0x${'00'.repeat(20)}`, value = 0n, gas = this.#block.gasLimit, axes }) {
		if (this.#busy) throw new Error('This session is already running a sweep')
		this.#busy = true
		try {
			const calldata = getBytes(data)
			const w = new Writer()
				.address(from)
				.address(to)
				.word(value)
				.u64(gas)
				.u64(this.#block.baseFeePerGas ?? 0n)
			w.u32(calldata.length).raw(calldata).u32(axes.length)
			for (const axis of axes) {
				if (!axis.values.length) throw new RangeError('Every axis needs at least one value')
				if ('offset' in axis) {
					if (!(axis.offset >= 0 && axis.offset + 32 <= calldata.length))
						throw new RangeError('Axis is outside calldata')
					w.u8(0).u32(axis.offset)
				} else w.u8(1).address(axis.address).word(axis.slot)
				w.u32(axis.values.length)
				for (const v of axis.values) {
					if (v.length !== 32) throw new RangeError('Axis values must be 32 bytes')
					w.raw(v)
				}
			}
			this.#write(w)
			const cells = this.#wasm.prepare()
			let waves = 0
			for (let missing = this.#wasm.run(); missing > 0; missing = this.#wasm.run()) {
				if (++waves > MAX_WAVES) throw new Error(`State was still missing after ${MAX_WAVES} waves`)
				await this.#supply(missing)
			}
			return this.#collect(cells, waves)
		} finally {
			this.#busy = false
		}
	}

	#collect(cells, waves) {
		const { memory, status_ptr, gas_ptr, spans_ptr, output_ptr, output_len } = this.#wasm
		const status = new Uint8Array(memory.buffer, status_ptr(), cells).slice()
		const gas = new Uint32Array(memory.buffer, gas_ptr(), cells).slice()
		const spans = new Uint32Array(memory.buffer, spans_ptr(), cells * 2).slice()
		const output = new Uint8Array(memory.buffer, output_ptr(), output_len()).slice()
		const view = new DataView(output.buffer)
		const bytes = (cell) => output.subarray(spans[cell * 2], spans[cell * 2] + spans[cell * 2 + 1])
		return {
			cells,
			waves,
			gas,
			status: (cell) => STATUS[status[cell]],
			data: (cell) => hexlify(bytes(cell)),
			/** Reads 32-byte word `index` of a successful cell; anything else throws instead of reading as 0. */
			uint: (cell, index = 0) => {
				if (status[cell] !== 1) throw new Error(`Cell ${cell} ended with ${STATUS[status[cell]]}`)
				if ((index + 1) * 32 > spans[cell * 2 + 1]) throw new RangeError(`Cell ${cell} has no word ${index}`)
				const at = spans[cell * 2] + index * 32
				let result = 0n
				for (let i = 0; i < 4; i++) result = (result << 64n) | view.getBigUint64(at + i * 8)
				return result
			},
		}
	}
}

const WORD_TYPE = /^(u?int\d*|address|bool|bytes\d+)$/

/** One 32-byte ABI word, validated by ethers. */
export const word = (type, value) => getBytes(AbiCoder.defaultAbiCoder().encode([type], [value]))

/**
 * Sweeps a contract method. `axes` entries are `{ arg, values }` (argument index or name) or
 * `{ address, slot, values }` (a uint256 storage override).
 *
 * @param {Sweep} sweep
 * @param {import('ethers').Contract} contract
 */
export const sweepMethod = async (sweep, contract, method, args, axes, overrides = {}) => {
	const fragment = contract.interface.getFunction(method)
	if (!fragment) throw new TypeError(`Unknown method ${method}`)
	const encoded = axes.map((axis) => {
		if (!('arg' in axis))
			return { address: axis.address, slot: axis.slot, values: axis.values.map((v) => word('uint256', v)) }
		const index =
			typeof axis.arg === 'number' ? axis.arg : fragment.inputs.findIndex((input) => input.name === axis.arg)
		// Every argument up to the swept one must occupy one head word, so its offset is known.
		const head = fragment.inputs.slice(0, index + 1)
		if (!fragment.inputs[index] || !head.every((input) => WORD_TYPE.test(input.type))) {
			throw new TypeError(`Argument ${axis.arg} of ${method} cannot be swept`)
		}
		return { offset: 4 + index * 32, values: axis.values.map((v) => word(fragment.inputs[index].type, v)) }
	})
	return sweep.run({
		to: await contract.getAddress(),
		data: contract.interface.encodeFunctionData(fragment, args),
		...overrides,
		axes: encoded,
	})
}
