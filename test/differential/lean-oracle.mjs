#!/usr/bin/env node
/**
 * Lean <-> TypeScript differential oracle fuzzer.
 *
 * Generates request lines for `lake exe tevm-ethers-lean-ref` (the executable models in
 * `verify/lean/TevmEthersSpec/`, the same definitions the theorems in `TevmEthersVerify/` are
 * about), computes the answer the production stack gives for each one, and requires the two to
 * agree on every line. The production side is the real `TevmProvider`, `Contract`, and `Interface`
 * from `src/`, real ethers, and real viem. Nothing on the TypeScript side re-implements a model.
 *
 *   node test/differential/lean-oracle.mjs [--runs 400] [--seed 20261206] [--oracle <path>]
 *
 * Exit code 1 on the first mismatch (0-tolerance), on an oracle crash, or if the oracle is missing.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AbiCoder, fromTwos, getBigInt, JsonRpcApiProvider, Network, toBeHex, toQuantity, toTwos } from 'ethers'
import * as fc from 'fast-check'
import { numberToHex } from 'viem'
import { Interface, TevmProvider } from '../../src/index.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`)
	return index >= 0 ? args[index + 1] : fallback
}
const runs = Number(option('runs', process.env.DIFF_RUNS ?? 400))
const seed = Number(option('seed', process.env.FUZZ_SEED ?? 20261206))
const oracle = resolve(root, option('oracle', 'verify/lean/.lake/build/bin/tevm-ethers-lean-ref'))
if (!existsSync(oracle)) {
	console.error(`FAIL: Lean oracle not found at ${oracle}; run \`lake build\` in verify/lean first`)
	process.exit(1)
}

const sample = (arbitrary, count = runs) => fc.sample(arbitrary, { seed, numRuns: count })
const rejection = 'Expected a Tevm node extended with tevmActions() and tevmSend()'
const chainId = async (request) => ({ jsonrpc: '2.0', id: request.id, result: '0x1' })
const int256 = new Interface(['function f(int256 x) pure returns (int256)'])
const coder = AbiCoder.defaultAbiCoder()

/** @type {{ kind: string, line: string, expected: string }[]} */
const vectors = []
const add = (kind, line, expected) => vectors.push({ kind, line, expected: String(expected) })
const agree = (label, values) => {
	if (new Set(values).size !== 1)
		throw new Error(`production stack disagrees with itself on ${label}: ${values.join(' vs ')}`)
	return values[0]
}

// Q: QUANTITY encoding. ethers (request side) and viem (the Tevm node's response side) must both match Lean.
const uint256 = fc.oneof(
	fc.bigInt({ min: 0n, max: 2n ** 256n - 1n }),
	fc.bigInt({ min: 0n, max: 2n ** 64n }),
	fc.integer({ min: 0, max: 256 }).map((bits) => 2n ** BigInt(bits) - 1n),
	fc.integer({ min: 0, max: 255 }).map((bits) => 2n ** BigInt(bits)),
	fc.constantFrom(0n, 1n, 9n, 10n, 15n, 16n, 900n),
)
for (const n of await sample(uint256)) add('Q', `Q ${n}`, agree(`Q ${n}`, [toQuantity(n), numberToHex(n)]))

// P: lenient QUANTITY parsing as ethers performs it on node responses. Leading zeros and both digit
// cases parse; a missing digit or a non-hex character is rejected.
const hexDigits = fc.string({ unit: fc.constantFrom(...'0123456789abcdefABCDEF'), minLength: 1, maxLength: 70 })
const malformed = fc.oneof(
	fc.constant('0x'),
	fc
		.tuple(hexDigits, fc.constantFrom('g', 'G', 'z', '_', '.', '+', '-', 'x'), fc.nat())
		.map(
			([digits, bad, at]) =>
				`0x${digits.slice(0, at % (digits.length + 1))}${bad}${digits.slice(at % (digits.length + 1))}`,
		),
)
for (const text of await sample(
	fc.oneof({ weight: 3, arbitrary: hexDigits.map((digits) => `0x${digits}`) }, { weight: 1, arbitrary: malformed }),
)) {
	let expected
	try {
		expected = getBigInt(text).toString()
	} catch {
		expected = 'invalid'
	}
	add('P', `P ${text}`, expected)
}

// C: canonical form. A canonical string is what both encoders emit for the value it parses to.
const canonicalish = fc.oneof(
	uint256.map((n) => toQuantity(n)),
	uint256.map((n) => `0x0${n.toString(16)}`),
	uint256.map((n) => `0x${n.toString(16).toUpperCase()}`),
	malformed,
)
for (const text of await sample(canonicalish)) {
	const canonical = /^0x(0|[1-9a-f][0-9a-f]*)$/.test(text)
	if (canonical) agree(`C ${text}`, [text, toQuantity(BigInt(text)), numberToHex(BigInt(text))])
	add('C', `C ${text}`, canonical ? '1' : '0')
}

// R: client resolution against the real constructor.
const transport = (send, bulk) => ({
	...(send ? { send: chainId } : {}),
	...(bulk ? { sendBulk: async (requests) => requests } : {}),
})
const construct = (client, inner) => {
	try {
		const provider = new TevmProvider(client)
		const selected = provider.tevm
		provider.destroy()
		if (selected === client) return 'client'
		if (selected === inner) return 'inner'
		throw new Error('provider.tevm is neither the client nor its tevm member')
	} catch (error) {
		if (error instanceof TypeError && error.message === rejection) return 'reject'
		throw error
	}
}
const bit = (value) => (value ? '1' : '0')
const primitives = [null, undefined, 0, '', false, Number.NaN, 0n, 1, 'tevm', true, 1n, Symbol('tevm')]
for (const value of primitives) add('R', `R p ${bit(Boolean(value))}`, construct(value))
for (const [s, b] of await sample(fc.tuple(fc.boolean(), fc.boolean()), Math.ceil(runs / 4))) {
	add('R', `R d ${bit(s)} ${bit(b)}`, construct(transport(s, b)))
	add('R', `R d ${bit(s)} ${bit(b)}`, construct(Object.assign(() => undefined, transport(s, b))))
	const [empty] = await fc.sample(fc.constantFrom(null, undefined, 0, 'node', 7n), {
		seed: seed + vectors.length,
		numRuns: 1,
	})
	add('R', `R w n ${bit(s)} ${bit(b)}`, construct({ ...transport(s, b), tevm: empty }, empty))
}
for (const [is, ib, s, b] of await sample(
	fc.tuple(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean()),
	Math.ceil(runs / 4),
)) {
	const inner = transport(is, ib)
	add('R', `R w ${bit(is)} ${bit(ib)} ${bit(s)} ${bit(b)}`, construct({ ...transport(s, b), tevm: inner }, inner))
}

// D: batch sizes of the real ethers drain loop, for TevmProvider's own configuration (max = 1) and
// for other `batchMaxCount` values on a bare `JsonRpcApiProvider`.
class Recorder extends JsonRpcApiProvider {
	sizes = []
	constructor(max) {
		super(Network.from(1), { staticNetwork: Network.from(1), batchMaxCount: max, batchStallTime: 0, cacheTimeout: -1 })
		this._start()
	}
	_send = async (payload) => {
		const batch = Array.isArray(payload) ? payload : [payload]
		this.sizes.push(batch.length)
		return batch.map((request) => ({ jsonrpc: '2.0', id: request.id, result: null }))
	}
}
for (const [max, n] of await sample(
	fc.tuple(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 0, max: 24 })),
	Math.ceil(runs / 4),
)) {
	const recorder = new Recorder(max)
	await Promise.all(Array.from({ length: n }, (_, index) => recorder.send(`m_${index}`, [])))
	recorder.destroy()
	add('D', `D ${max} ${n}`, recorder.sizes.length ? recorder.sizes.join(',') : '-')
}
for (const n of await sample(fc.integer({ min: 0, max: 24 }), Math.ceil(runs / 4))) {
	const sizes = []
	let bulk = 0
	const provider = new TevmProvider({
		send: async (request) => {
			if (request.method !== 'eth_chainId') sizes.push(1)
			return { jsonrpc: '2.0', id: request.id, result: '0x1' }
		},
		sendBulk: async (requests) => {
			bulk++
			sizes.push(requests.length)
			return requests.map((request) => ({ jsonrpc: '2.0', id: request.id, result: null }))
		},
	})
	await Promise.all(Array.from({ length: n }, (_, index) => provider.send(`m_${index}`, [])))
	provider.destroy()
	if (bulk !== 0) throw new Error('TevmProvider reached sendBulk through the provider API')
	add('D', `D 1 ${n}`, sizes.length ? sizes.join(',') : '-')
}

// X: response routing of the real ethers demultiplexer through TevmProvider._send.
const routing = fc.tuple(fc.integer({ min: 0, max: 5 }), fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 6 }))
for (const [target, ids] of await sample(routing)) {
	const provider = new TevmProvider({
		send: async (request) => chainId(request),
		sendBulk: async (requests) => {
			const probe = requests.find((request) => request.method === 'probe')
			return ids.map((id, index) => ({
				jsonrpc: '2.0',
				id: id === target ? probe.id : probe.id + 1000 + id,
				result: index,
			}))
		},
	})
	await provider.on('error', () => {})
	// Route one request through the array branch of `_send`, then let ethers pick its response.
	const single = provider._send
	provider._send = (payload) =>
		Array.isArray(payload) || payload.method !== 'probe' ? single(payload) : single([payload])
	let expected
	try {
		expected = String(await provider.send('probe', []))
	} catch (error) {
		if (error.shortMessage !== 'missing response for request') throw error
		expected = 'missing'
	}
	provider.destroy()
	add('X', `X ${target} ${ids.length ? ids.join(',') : '-'}`, expected)
}

// G: compare the concrete RPC prefix and the final positional match independently.
// Return one candidate even when the transport would normally exclude it.
const topicId = fc.integer({ min: 10, max: 12 })
const positions = fc.array(fc.array(topicId, { maxLength: 3 }), { maxLength: 4 })
const topicWord = (id) => `0x${id.toString(16).repeat(64)}`
const topicProvider = new TevmProvider({
	send: chainId,
	sendBulk: async (requests) => Promise.all(requests.map(chainId)),
})
try {
	const boundaries = [
		[[], []],
		[[[]], []],
		[
			[[10], [], [11, 12]],
			[10, 10, 11, 12],
		],
		[
			[[10], [], [11, 12]],
			[10, 10, 10, 12],
		],
	]
	for (const [rules, topics] of [
		...boundaries,
		...(await sample(fc.tuple(positions, fc.array(topicId, { maxLength: 4 })))),
	]) {
		const query = rules.map((r) => {
			if (!r.length) return null
			if (r.length === 1) return `0x${topicWord(r[0]).slice(2).toUpperCase()}`
			return r.map(topicWord)
		})
		let prefix
		topicProvider.send = async (method, params) => {
			if (method === 'eth_chainId') return '0x1'
			if (method !== 'eth_getLogs' || prefix !== undefined) throw new Error(`Unexpected call: ${method}`)
			prefix = params[0].topics?.length ?? 0
			return [
				{
					address: `0x${'11'.repeat(20)}`,
					blockHash: topicWord(1),
					transactionHash: topicWord(2),
					blockNumber: '0x1',
					transactionIndex: '0x0',
					data: '0x',
					removed: false,
					logIndex: '0x0',
					topics: topics.map(topicWord),
				},
			]
		}
		const logs = await topicProvider.getLogs({ topics: query, fromBlock: 1, toBlock: 1 })
		const encoded = rules.map((r) => r.join(',') || '*').join(':') || '-'
		add('G', `G ${encoded} ${topics.join(',') || '-'}`, `${prefix}:${logs.length}`)
	}
} finally {
	topicProvider.destroy()
}

// T / F: int256 words, through ethers' maths and through the exported Interface.
const signed = fc.oneof(
	fc.bigInt({ min: -(2n ** 255n), max: 2n ** 255n - 1n }),
	fc.bigInt({ min: -(2n ** 64n), max: 2n ** 64n }),
	fc.integer({ min: 0, max: 255 }).map((bits) => -(2n ** BigInt(bits))),
	fc.integer({ min: 0, max: 255 }).map((bits) => 2n ** BigInt(bits) - 1n),
	fc.constantFrom(0n, -1n, 1n, 2n ** 255n, -(2n ** 255n) - 1n, 2n ** 256n, -(2n ** 256n)),
)
for (const x of await sample(signed)) {
	let expected
	try {
		const viaMaths = toBeHex(toTwos(x, 256), 32).slice(2)
		expected = agree(`T ${x}`, [viaMaths, int256.encodeFunctionData('f', [x]).slice(10)])
	} catch {
		expected = 'range'
	}
	add('T', `T ${x}`, expected)
}
for (const bytes of await sample(fc.uint8Array({ minLength: 32, maxLength: 32 }))) {
	const word = Buffer.from(bytes).toString('hex')
	const viaMaths = fromTwos(BigInt(`0x${word}`), 256)
	const viaInterface = int256.decodeFunctionResult('f', `0x${word}`)[0]
	add('F', `F ${word}`, agree(`F ${word}`, [viaMaths.toString(), viaInterface.toString()]))
}

// L: padded length of a dynamic payload as the real ABI coder emits it.
for (const n of await sample(
	fc.oneof(fc.integer({ min: 0, max: 400 }), fc.constantFrom(0, 1, 31, 32, 33, 63, 64, 65)),
)) {
	const encoded = coder.encode(['bytes'], [new Uint8Array(n)])
	add('L', `L ${n}`, (encoded.length - 2) / 2 - 64)
}

// Protocol sanity: liveness and fail-closed parsing of the oracle itself.
add('PING', 'PING', 'PONG')
add('ERR', 'Q -1', 'ERR bad-request')
add('ERR', 'D 0 3', 'ERR bad-request')
add('ERR', 'nonsense', 'ERR bad-request')

const run = spawnSync(oracle, [], {
	input: `${vectors.map((vector) => vector.line).join('\n')}\n`,
	encoding: 'utf8',
	maxBuffer: 1 << 28,
})
if (run.status !== 0) {
	console.error(`FAIL: oracle exited with ${run.status ?? run.signal}: ${run.stderr}`)
	process.exit(1)
}
const answers = run.stdout.split('\n').slice(0, -1)
if (answers.length !== vectors.length) {
	console.error(`FAIL: oracle answered ${answers.length} of ${vectors.length} requests`)
	process.exit(1)
}

const perKind = new Map()
let mismatches = 0
vectors.forEach((vector, index) => {
	perKind.set(vector.kind, (perKind.get(vector.kind) ?? 0) + 1)
	if (answers[index] === vector.expected) return
	mismatches++
	if (mismatches <= 20)
		console.error(`MISMATCH ${vector.line}\n  lean:       ${answers[index]}\n  production: ${vector.expected}`)
})
const breakdown = [...perKind].map(([kind, count]) => `${kind}=${count}`).join(' ')
console.log(`DIFFERENTIAL_VECTORS total=${vectors.length} mismatches=${mismatches} seed=${seed} ${breakdown}`)
process.exit(mismatches === 0 ? 0 : 1)
