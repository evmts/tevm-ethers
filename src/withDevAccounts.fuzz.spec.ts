import { PREFUNDED_ACCOUNTS, PREFUNDED_PRIVATE_KEYS } from '@tevm/utils'
import { hexlify, type JsonRpcPayload, type TransactionResponse, type TypedDataField, Wallet } from 'ethers'
import * as fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TevmProvider } from './TevmProvider.js'

/**
 * Property fuzzing of the development accounts. `withDevAccounts` signs with viem accounts, so every signature is
 * compared with the one an ethers `Wallet` produces from the same key.
 *
 * `FUZZ_RUNS` scales the number of generated cases per property (default 1). `FUZZ_SEED` replays a run.
 */
const scale = Number(process.env['FUZZ_RUNS'] ?? 1)
const seed = Number(process.env['FUZZ_SEED'] ?? 20261206)
const runs = (base: number) => ({ seed, numRuns: Math.max(1, Math.round(base * scale)) })
/** Per-test time limit. Scales with `FUZZ_RUNS` so deep campaigns are not cut short. */
const timeout = 120_000 * Math.max(1, scale)

let vectors = 0
afterAll(() => console.log(`FUZZ_VECTORS src/withDevAccounts.fuzz.spec.ts ${vectors}`))

const accountIndex = fc.integer({ min: 0, max: PREFUNDED_ACCOUNTS.length - 1 })
const addressAt = (index: number) => PREFUNDED_ACCOUNTS[index]?.address ?? ''
const walletAt = (index: number) => new Wallet(PREFUNDED_PRIVATE_KEYS[index] ?? '')
const bytes = (minLength: number, maxLength: number) =>
	fc.uint8Array({ minLength, maxLength }).map((value) => hexlify(value))

type TypedValue = { type: string; value: unknown }
const atom: fc.Arbitrary<TypedValue> = fc.oneof(
	fc.integer({ min: 1, max: 32 }).chain((size) =>
		fc.oneof(
			fc.bigInt({ min: 0n, max: 2n ** BigInt(size * 8) - 1n }).map((value) => ({ type: `uint${size * 8}`, value })),
			fc
				.bigInt({ min: -(2n ** BigInt(size * 8 - 1)), max: 2n ** BigInt(size * 8 - 1) - 1n })
				.map((value) => ({ type: `int${size * 8}`, value })),
			bytes(size, size).map((value) => ({ type: `bytes${size}`, value })),
		),
	),
	fc.boolean().map((value) => ({ type: 'bool', value })),
	fc.string({ unit: 'grapheme', maxLength: 40 }).map((value) => ({ type: 'string', value })),
	bytes(0, 70).map((value) => ({ type: 'bytes', value })),
	bytes(20, 20).map((value) => ({ type: 'address', value })),
	fc
		.array(fc.bigInt({ min: 0n, max: 2n ** 256n - 1n }), { maxLength: 4 })
		.map((value) => ({ type: 'uint256[]', value })),
)
const struct = (name: string, extra: fc.Arbitrary<TypedValue[]>) =>
	fc.tuple(fc.array(atom, { minLength: 1, maxLength: 5 }), extra).map(([atoms, nested]) => {
		const members = [...atoms, ...nested]
		const fields: TypedDataField[] = members.map(({ type }, index) => ({ name: `f${index}`, type }))
		return { name, fields, value: Object.fromEntries(members.map(({ value }, index) => [`f${index}`, value])) }
	})
const typedData = struct('Inner', fc.constant([])).chain((inner) =>
	struct(
		'Root',
		fc.constantFrom(
			[],
			[{ type: 'Inner', value: inner.value }],
			[{ type: 'Inner[]', value: [inner.value, inner.value] }],
		),
	).map((root) => ({
		types: {
			Root: root.fields,
			...(root.fields.some(({ type }) => type.startsWith('Inner')) ? { Inner: inner.fields } : {}),
		},
		value: root.value,
	})),
)
const domain = fc.record(
	{
		name: fc.string({ maxLength: 12 }),
		version: fc.string({ maxLength: 4 }),
		chainId: fc.bigInt({ min: 1n, max: 2n ** 53n - 1n }),
		verifyingContract: bytes(20, 20),
		salt: bytes(32, 32),
	},
	{ requiredKeys: ['name'] },
)

describe('development accounts', () => {
	let provider: TevmProvider
	beforeAll(async () => {
		provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
	})
	afterAll(() => provider?.destroy())

	it(
		'signs any message like the Wallet with the same key',
		async () => {
			await fc.assert(
				fc.asyncProperty(accountIndex, fc.uint8Array({ maxLength: 200 }), async (index, message) => {
					vectors++
					const signer = await provider.getSigner(index)
					const expected = await walletAt(index).signMessage(message)
					expect(await signer.signMessage(message)).toBe(expected)
					expect(await signer._legacySignMessage(message)).toBe(expected)
				}),
				runs(80),
			)
		},
		timeout,
	)

	it(
		'signs any typed data like the Wallet with the same key',
		async () => {
			await fc.assert(
				fc.asyncProperty(accountIndex, domain, typedData, async (index, fields, { types, value }) => {
					vectors++
					const signer = await provider.getSigner(index)
					expect(await signer.signTypedData(fields, types, value)).toBe(
						await walletAt(index).signTypedData(fields, types, value),
					)
				}),
				runs(120),
			)
		},
		timeout,
	)

	it(
		'mines every concurrent send once, with consecutive nonces per account',
		async () => {
			const transfer = fc.record({ from: accountIndex, value: fc.integer({ min: 0, max: 1000 }), twin: fc.boolean() })
			await fc.assert(
				fc.asyncProperty(
					fc.constantFrom('auto' as const, 'manual' as const),
					fc.array(fc.array(transfer, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 3 }),
					async (type, rounds) => {
						vectors++
						const fresh = await TevmProvider.createMemoryProvider({ miningConfig: { type } })
						const twin = new TevmProvider(fresh.tevm)
						const recipient = `0x${'42'.repeat(20)}`
						const sent: TransactionResponse[] = []
						try {
							for (const round of rounds) {
								const responses = await Promise.all(
									round.map(async ({ from, value, twin: useTwin }) => {
										const signer = await (useTwin ? twin : fresh).getSigner(from)
										return signer.sendTransaction({ to: recipient, value })
									}),
								)
								if (type === 'manual') await fresh.tevm.mine()
								sent.push(...responses)
							}
							const transfers = rounds.flat()
							for (const [index, transaction] of sent.entries()) {
								const { from } = transfers[index] ?? { from: 0 }
								expect(await fresh.getTransactionReceipt(transaction.hash)).toMatchObject({
									status: 1,
									hash: transaction.hash,
									from: addressAt(from),
								})
							}
							for (const [index, account] of PREFUNDED_ACCOUNTS.entries()) {
								const nonces = sent.filter((_, i) => transfers[i]?.from === index).map(({ nonce }) => nonce)
								expect(nonces.sort((a, b) => a - b)).toEqual(nonces.map((_, i) => i))
								expect(await fresh.getTransactionCount(account.address)).toBe(nonces.length)
							}
							expect(await fresh.getBalance(recipient)).toBe(
								BigInt(transfers.reduce((total, { value }) => total + value, 0)),
							)
						} finally {
							twin.destroy()
							fresh.destroy()
						}
					},
				),
				runs(12),
			)
		},
		timeout,
	)

	const junk = fc.oneof(
		fc.jsonValue(),
		fc.constantFrom<unknown>('0x', '0xzz', '{}', '{"types":{}}', { from: addressAt(0), gas: '0xzz' }, null),
		accountIndex.map(addressAt),
	)
	const accountMethod = fc.constantFrom(
		'eth_accounts',
		'eth_requestAccounts',
		'personal_sign',
		'eth_sign',
		'eth_signTypedData_v4',
		'eth_signTransaction',
	)

	it(
		'answers account requests in a batch exactly as it answers them alone',
		async () => {
			const call = fc.oneof(
				fc.record({ method: accountMethod, params: fc.array(junk, { maxLength: 3 }) }),
				fc.constant({ method: 'eth_chainId', params: [] as unknown[] }),
				fc.constant({ method: 'eth_getTransactionByHash', params: [`0x${'00'.repeat(32)}`] as unknown[] }),
			)
			await fc.assert(
				fc.asyncProperty(
					fc.uniqueArray(fc.record({ id: fc.integer({ min: 1, max: 2 ** 31 }), call }), {
						maxLength: 6,
						selector: (entry) => entry.id,
					}),
					async (entries) => {
						vectors++
						const batch: JsonRpcPayload[] = entries.map(({ id, call }) => ({ jsonrpc: '2.0', id, ...call }))
						const responses = await provider._send(batch)
						expect(responses).toHaveLength(batch.length)
						for (const request of batch) {
							expect(responses.filter((response) => response.id === request.id)).toEqual(await provider._send(request))
						}
					},
				),
				runs(80),
			)
		},
		timeout,
	)

	it(
		'rejects malformed account requests without touching the chain',
		async () => {
			// A transaction without a development sender belongs to the node, so every malformed one here has such a sender.
			const transaction = fc
				.tuple(
					accountIndex,
					fc.constantFrom('to', 'gas', 'value', 'nonce', 'data', 'chainId'),
					fc.constantFrom<unknown>('0xzz', 'x', {}, true),
				)
				.map(([from, field, value]) => ({ from: addressAt(from), [field]: value }))
			const request = fc.oneof(
				fc.record({
					method: fc.constantFrom('eth_sendTransaction', 'eth_signTransaction'),
					params: fc.tuple(transaction),
				}),
				fc.record({
					method: fc.constantFrom('personal_sign', 'eth_sign', 'eth_signTypedData_v4'),
					params: fc.array(fc.jsonValue(), { maxLength: 3 }),
				}),
			)
			const before = await provider.getBlockNumber()
			await fc.assert(
				fc.asyncProperty(request, async ({ method, params }) => {
					vectors++
					await expect(provider.request({ method, params })).rejects.toMatchObject({
						error: { code: expect.any(Number), message: expect.any(String) },
					})
					expect((await provider.getSigner(1)).address).toBe(addressAt(1))
				}),
				runs(150),
			)
			expect(await provider.getBlockNumber()).toBe(before)
		},
		timeout,
	)
})
