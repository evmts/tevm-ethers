import {
	AbiCoder,
	concat,
	Contract as EthersContract,
	Interface as EthersInterface,
	getAddress,
	hexlify,
	id,
	Result,
	type TransactionRequest,
} from 'ethers'
import * as fc from 'fast-check'
import { type Abi, decodeFunctionData, decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem'
import { afterAll, describe, expect, it } from 'vitest'
import { Contract, Interface } from './Contract.js'

const address = '0x0000000000000000000000000000000000001234'
const signature = 'echo((address,int256,bytes)[],string)'
const abi = parseAbi([
	'function echo((address owner, int256 delta, bytes payload)[] rows, string label) view returns ((address owner, int256 delta, bytes payload)[] result, string text)',
	'event Updated(string indexed label, uint8 amount, bytes payload)',
	'error Rejected(int256 delta, bytes payload)',
])
const iface = new Interface(abi)
const coder = AbiCoder.defaultAbiCoder()
const echoTypes = ['tuple(address,int256,bytes)[]', 'string']
const selector = id(signature).slice(0, 10)
const signed256 = fc.bigInt({ min: -(2n ** 255n), max: 2n ** 255n - 1n })
const bytes = fc.uint8Array({ maxLength: 64 }).map((value) => hexlify(value) as `0x${string}`)
const account = fc
	.uint8Array({ minLength: 20, maxLength: 20 })
	.map((value) => getAddress(hexlify(value)) as `0x${string}`)
const label = fc.oneof(fc.string({ maxLength: 24 }), fc.constantFrom('', 'café', '東京', '🚀', 'a\u0000b'))
const rows = fc.array(fc.tuple(account, signed256, bytes), { maxLength: 6 })
const scale = Number(process.env['FUZZ_RUNS'] ?? 1)
const options = { seed: Number(process.env['FUZZ_SEED'] ?? 20261124), numRuns: Math.max(1, Math.round(150 * scale)) }

const timeout = 120_000 * Math.max(1, scale)

let vectors = 0
afterAll(() => console.log(`FUZZ_VECTORS src/contract/Contract.fuzz.spec.ts ${vectors}`))

describe('ABI adapter properties', () => {
	it(
		'round-trips nested arguments through Interface and Contract runners',
		async () => {
			await fc.assert(
				fc.asyncProperty(rows, label, async (items, text) => {
					vectors++
					const encoded = coder.encode(echoTypes, [items, text])
					const calldata = concat([selector, encoded])
					expect(iface.encodeFunctionData('echo', [items, text])).toBe(calldata)
					expect(iface.decodeFunctionData('echo', calldata).toArray(true)).toEqual([items, text])

					const contract = new Contract(address, iface, {
						provider: null,
						async call(tx: TransactionRequest) {
							expect(tx).toMatchObject({ to: address, data: calldata, blockTag: 'latest' })
							return encoded
						},
					})
					const named = items.map(([owner, delta, payload]) => ({ owner, delta, payload }))
					const result = await contract.echo(named, text, { blockTag: 'latest' })
					expect(result.toArray(true)).toEqual([items, text])
				}),
				options,
			)
		},
		timeout,
	)

	it(
		'decodes indexed event hashes and typed custom errors',
		async () => {
			await fc.assert(
				fc.property(label, fc.integer({ min: 0, max: 255 }), bytes, signed256, (text, amount, payload, delta) => {
					vectors++
					const topics = [id('Updated(string,uint8,bytes)'), id(text)]
					const data = coder.encode(['uint8', 'bytes'], [amount, payload])
					const { args } = iface.parseLog({ topics, data }) ?? expect.unreachable('Expected an Updated log')
					expect(args[0].hash).toBe(topics[1])
					expect(args[1]).toBe(BigInt(amount))
					expect(args[2]).toBe(payload)

					const encodedError = iface.encodeErrorResult('Rejected', [delta, payload])
					expect(encodedError).toBe(
						concat([id('Rejected(int256,bytes)').slice(0, 10), coder.encode(['int256', 'bytes'], [delta, payload])]),
					)
					expect(iface.parseError(encodedError)?.args.toArray()).toEqual([delta, payload])
				}),
				options,
			)
		},
		timeout,
	)
})

type AbiType = { type: string; components?: AbiType[] }
type Typed = { abi: AbiType; value: fc.Arbitrary<unknown> }

const hex = (length: number) =>
	fc.uint8Array({ minLength: length, maxLength: length }).map((value) => hexlify(value) as `0x${string}`)
const leaf: fc.Arbitrary<Typed> = fc.oneof(
	fc.integer({ min: 1, max: 32 }).map((size) => ({
		abi: { type: `uint${size * 8}` },
		value: fc.oneof(
			fc.bigInt({ min: 0n, max: 2n ** BigInt(size * 8) - 1n }),
			fc.constantFrom(0n, 1n, 2n ** BigInt(size * 8) - 1n),
		),
	})),
	fc.integer({ min: 1, max: 32 }).map((size) => ({
		abi: { type: `int${size * 8}` },
		value: fc.oneof(
			fc.bigInt({ min: -(2n ** BigInt(size * 8 - 1)), max: 2n ** BigInt(size * 8 - 1) - 1n }),
			fc.constantFrom(0n, -1n, -(2n ** BigInt(size * 8 - 1)), 2n ** BigInt(size * 8 - 1) - 1n),
		),
	})),
	fc.integer({ min: 1, max: 32 }).map((size) => ({ abi: { type: `bytes${size}` }, value: hex(size) })),
	fc.constant({ abi: { type: 'bool' }, value: fc.boolean() }),
	fc.constant({ abi: { type: 'address' }, value: account }),
	fc.constant({ abi: { type: 'bytes' }, value: bytes }),
	fc.constant({ abi: { type: 'string' }, value: label }),
)
const { typed } = fc.letrec<{ typed: Typed }>((tie) => ({
	typed: fc.oneof(
		{ maxDepth: 3, depthIdentifier: 'abi' },
		leaf,
		tie('typed').map((inner) => ({
			abi: { ...inner.abi, type: `${inner.abi.type}[]` },
			value: fc.array(inner.value, { maxLength: 3 }),
		})),
		fc.tuple(tie('typed'), fc.integer({ min: 1, max: 3 })).map(([inner, length]) => ({
			abi: { ...inner.abi, type: `${inner.abi.type}[${length}]` },
			value: fc.array(inner.value, { minLength: length, maxLength: length }),
		})),
		fc.array(tie('typed'), { minLength: 1, maxLength: 3 }).map((members) => ({
			abi: { type: 'tuple', components: members.map((entry) => entry.abi) },
			value: fc.tuple(...members.map((entry) => entry.value)),
		})),
	),
}))
const signatureCase = fc
	.array(typed, { minLength: 1, maxLength: 4 })
	.chain((inputs) =>
		fc.tuple(fc.constant(inputs.map((entry) => entry.abi)), fc.tuple(...inputs.map((entry) => entry.value))),
	)

/** viem decodes integers of 48 bits or fewer to `number`; ethers decodes every integer to `bigint`. */
const normalize = (value: unknown): unknown => {
	if (value instanceof Result) return normalize(value.toArray())
	if (Array.isArray(value)) return value.map(normalize)
	return typeof value === 'number' ? BigInt(value) : value
}

describe('ABI adapter differential (ethers through @tevm/ethers vs viem)', () => {
	it('exports the ethers classes themselves', () => {
		expect(Contract).toBe(EthersContract)
		expect(Interface).toBe(EthersInterface)
	})

	it(
		'encodes and decodes random signatures identically to viem',
		async () => {
			await fc.assert(
				fc.asyncProperty(signatureCase, async ([inputs, values]) => {
					vectors++
					const fragment = { type: 'function', name: 'f', stateMutability: 'view', inputs, outputs: inputs }
					const viemAbi = [fragment] as unknown as Abi
					const adapter = new Interface([fragment])

					const calldata = adapter.encodeFunctionData('f', values)
					expect(calldata).toBe(encodeFunctionData({ abi: viemAbi, functionName: 'f', args: values }))
					expect(normalize(adapter.decodeFunctionData('f', calldata))).toEqual(values)
					expect(normalize(decodeFunctionData({ abi: viemAbi, data: calldata as `0x${string}` }).args)).toEqual(values)

					const returned = adapter.encodeFunctionResult('f', values) as `0x${string}`
					expect(`0x${calldata.slice(10)}`).toBe(returned)
					expect(normalize(adapter.decodeFunctionResult('f', returned))).toEqual(values)
					const viaViem = decodeFunctionResult({ abi: viemAbi, functionName: 'f', data: returned })
					expect(normalize(inputs.length === 1 ? [viaViem] : viaViem)).toEqual(values)

					const contract = new Contract(address, adapter, {
						provider: null,
						async call(tx: TransactionRequest) {
							expect(tx.data).toBe(calldata)
							return returned
						},
					})
					const result = await contract.getFunction('f')(...values)
					expect(normalize(inputs.length === 1 ? [result] : result)).toEqual(values)
				}),
				{ ...options, numRuns: options.numRuns * 4 },
			)
		},
		timeout,
	)
})
