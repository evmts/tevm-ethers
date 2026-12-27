import { type JsonRpcPayload, toQuantity } from 'ethers'
import * as fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TevmProvider } from './TevmProvider.js'

/**
 * Property and adversarial fuzzing of the provider adapter. Every property mirrors a theorem in
 * `verify/lean/TevmEthersVerify/` or `verify/smt/proofs/` and is cited from `SAFETY.md`.
 *
 * `FUZZ_RUNS` scales the number of generated cases per property (default 1). `FUZZ_SEED` replays a run.
 */
const scale = Number(process.env['FUZZ_RUNS'] ?? 1)
const seed = Number(process.env['FUZZ_SEED'] ?? 20261206)
const runs = (base: number) => ({ seed, numRuns: Math.max(1, Math.round(base * scale)) })
/** Per-test time limit. Scales with `FUZZ_RUNS` so deep campaigns are not cut short. */
const timeout = 120_000 * Math.max(1, scale)
const rejection = 'Expected a Tevm node extended with tevmActions() and tevmSend()'

let vectors = 0
afterAll(() => console.log(`FUZZ_VECTORS src/TevmProvider.fuzz.spec.ts ${vectors}`))

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Response = { jsonrpc: '2.0'; id: number; result: unknown } | { jsonrpc: '2.0'; id: number; error: unknown }
type Member = 'function' | 'missing' | 'junk'
type Shape = { send: Member; sendBulk: Member }
type ClientSpec =
	| { kind: 'primitive'; value: unknown }
	| { kind: 'direct'; own: Shape; callable: boolean; inherited: boolean }
	| { kind: 'wrapper'; inner: Shape | { primitive: unknown }; own: Shape; callable: boolean; inherited: boolean }

const answerChainId = async (request: JsonRpcPayload): Promise<Response> => ({
	jsonrpc: '2.0',
	id: request.id,
	result: '0x1',
})

const member = fc.constantFrom<Member>('function', 'function', 'missing', 'junk')
const shape = fc.record({ send: member, sendBulk: member })
const primitive = fc.oneof(
	fc.constantFrom<unknown>(null, undefined, 0, Number.NaN, '', 'tevm', false, true, 0n, 1n, Symbol('tevm')),
	fc.integer(),
	fc.string(),
	fc.bigInt(),
)
const clientSpec: fc.Arbitrary<ClientSpec> = fc.oneof(
	fc.record({ kind: fc.constant('primitive' as const), value: primitive }),
	fc.record({ kind: fc.constant('direct' as const), own: shape, callable: fc.boolean(), inherited: fc.boolean() }),
	fc.record({
		kind: fc.constant('wrapper' as const),
		inner: fc.oneof(shape, fc.record({ primitive })),
		own: shape,
		callable: fc.boolean(),
		inherited: fc.boolean(),
	}),
)

/** Builds members onto `target`, or onto its prototype when `inherited` is set. */
const build = (own: Shape, callable: boolean, inherited: boolean, extra: Record<string, unknown> = {}) => {
	const members: Record<string, unknown> = { ...extra }
	if (own.send === 'function') members['send'] = answerChainId
	if (own.send === 'junk') members['send'] = 'not a function'
	if (own.sendBulk === 'function') members['sendBulk'] = async (requests: JsonRpcPayload[]) => requests
	if (own.sendBulk === 'junk') members['sendBulk'] = 42
	const base: object = callable ? () => undefined : {}
	return inherited ? Object.setPrototypeOf(base, members) : Object.assign(base, members)
}

/** Independent reference model: the Lean `resolve` function in `TevmEthersSpec/ClientResolution.lean`. */
const usable = (candidate: Shape) => candidate.send === 'function' && candidate.sendBulk === 'function'
const decide = (spec: ClientSpec): 'client' | 'inner' | 'reject' => {
	if (spec.kind === 'primitive') return 'reject'
	if (spec.kind === 'direct') return usable(spec.own) ? 'client' : 'reject'
	return 'primitive' in spec.inner || !usable(spec.inner) ? 'reject' : 'inner'
}

describe('client resolution', () => {
	it(
		'accepts exactly the clients the model accepts and stores the selected transport',
		async () => {
			await fc.assert(
				fc.property(clientSpec, (spec) => {
					vectors++
					let client: unknown
					let inner: unknown
					if (spec.kind === 'primitive') {
						client = spec.value
					} else if (spec.kind === 'direct') {
						client = build(spec.own, spec.callable, spec.inherited)
					} else {
						inner = 'primitive' in spec.inner ? spec.inner.primitive : build(spec.inner, false, false)
						client = build(spec.own, spec.callable, spec.inherited, { tevm: inner })
					}
					const decision = decide(spec)
					if (decision === 'reject') {
						let thrown: unknown
						try {
							new TevmProvider(client as never).destroy()
						} catch (error) {
							thrown = error
						}
						expect(thrown).toBeInstanceOf(TypeError)
						expect((thrown as TypeError).message).toBe(rejection)
						return
					}
					const provider = new TevmProvider(client as never)
					try {
						expect(provider.tevm).toBe(decision === 'inner' ? inner : client)
						expect(typeof provider.tevm.send).toBe('function')
						expect(typeof provider.tevm.sendBulk).toBe('function')
					} finally {
						provider.destroy()
					}
				}),
				runs(600),
			)
		},
		timeout,
	)
})

type Planned = { outcome: 'result'; value: Json } | { outcome: 'error'; code: number; message: string }
const planned: fc.Arbitrary<Planned> = fc.oneof(
	fc.record({ outcome: fc.constant('result' as const), value: fc.jsonValue() as fc.Arbitrary<Json> }),
	fc.record({
		outcome: fc.constant('error' as const),
		code: fc.integer({ min: -32768, max: -32000 }),
		message: fc.string({ maxLength: 16 }),
	}),
)
const step = fc.record({
	plan: planned,
	delay: fc.integer({ min: 0, max: 3 }),
	params: fc.array(fc.jsonValue(), { maxLength: 3 }),
})

const settleAfter = async (ticks: number) => {
	for (let i = 0; i < ticks; i++) await Promise.resolve()
}

describe('JSON-RPC framing and response routing', () => {
	it(
		'sends one single payload per request and routes every response to its own request',
		async () => {
			await fc.assert(
				fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
					vectors++
					const seen: JsonRpcPayload[] = []
					let bulkCalls = 0
					const results = steps.map((entry) =>
						entry.plan.outcome === 'result' ? { wrapped: entry.plan.value } : undefined,
					)
					const provider = new TevmProvider({
						send: async (request: JsonRpcPayload): Promise<Response> => {
							if (request.method === 'eth_chainId') return answerChainId(request)
							seen.push(request)
							const index = Number(request.method.slice(2))
							const entry = steps[index]
							if (!entry) throw new Error(`unexpected method ${request.method}`)
							await settleAfter(entry.delay)
							return entry.plan.outcome === 'result'
								? { jsonrpc: '2.0', id: request.id, result: results[index] }
								: { jsonrpc: '2.0', id: request.id, error: { code: entry.plan.code, message: entry.plan.message } }
						},
						sendBulk: async () => {
							bulkCalls++
							return []
						},
					} as never)
					try {
						const settled = await Promise.allSettled(
							steps.map((entry, index) => provider.send(`m_${index}`, entry.params)),
						)
						expect(bulkCalls).toBe(0)
						expect(seen).toHaveLength(steps.length)
						const ids = seen.map((request) => request.id)
						expect(new Set(ids).size).toBe(ids.length)
						expect([...ids].sort((a, b) => a - b)).toEqual(ids)
						seen.forEach((request, index) => {
							expect(request).toMatchObject({ jsonrpc: '2.0', method: `m_${index}` })
							expect(request.params).toEqual(steps[index]?.params)
						})
						settled.forEach((outcome, index) => {
							const plan = steps[index]?.plan
							if (plan?.outcome === 'result') {
								// In-process transport: the result object is handed over by reference, never re-encoded.
								expect(outcome).toEqual({ status: 'fulfilled', value: results[index] })
								expect(outcome.status === 'fulfilled' && outcome.value).toBe(results[index])
							} else {
								expect(outcome.status).toBe('rejected')
								expect(outcome.status === 'rejected' && outcome.reason.error).toEqual({
									code: plan?.code,
									message: plan?.message,
								})
							}
						})
					} finally {
						provider.destroy()
					}
				}),
				runs(300),
			)
		},
		timeout,
	)

	it(
		'fails closed when the backend answers with a foreign id',
		async () => {
			await fc.assert(
				fc.asyncProperty(fc.integer({ min: 1, max: 1_000_000 }), fc.jsonValue(), async (offset, value) => {
					vectors++
					const provider = new TevmProvider({
						send: async (request: JsonRpcPayload): Promise<Response> =>
							request.method === 'eth_chainId'
								? answerChainId(request)
								: { jsonrpc: '2.0', id: request.id + offset, result: value },
						sendBulk: async () => [],
					} as never)
					const errors: unknown[] = []
					await provider.on('error', (error) => errors.push(error))
					try {
						await expect(provider.send('probe', [])).rejects.toMatchObject({
							code: 'BAD_DATA',
							shortMessage: 'missing response for request',
						})
						expect(errors).toHaveLength(1)
					} finally {
						provider.destroy()
					}
				}),
				runs(150),
			)
		},
		timeout,
	)

	it(
		'reports a throwing handler as a JSON-RPC error on the request that caused it and stays usable',
		async () => {
			await fc.assert(
				fc.asyncProperty(fc.string({ maxLength: 24 }), fc.boolean(), async (message, synchronous) => {
					vectors++
					let fail = true
					const provider = new TevmProvider({
						send: (request: JsonRpcPayload) => {
							if (request.method === 'eth_chainId' || !fail) return answerChainId(request)
							if (synchronous) throw Object.assign(new Error(message), { data: message })
							return Promise.reject(new Error(message))
						},
						sendBulk: async () => [],
					} as never)
					try {
						await expect(provider.send('probe', [])).rejects.toMatchObject({
							code: 'UNKNOWN_ERROR',
							error: { code: -32000, message },
							payload: { method: 'probe' },
						})
						expect(await provider._send({ jsonrpc: '2.0', id: 77, method: 'probe', params: [] })).toEqual([
							{
								id: 77,
								method: 'probe',
								jsonrpc: '2.0',
								error: { code: -32000, message, ...(synchronous ? { data: message } : {}) },
							},
						])
						fail = false
						await expect(provider.send('probe', [])).resolves.toBe('0x1')
					} finally {
						provider.destroy()
					}
				}),
				runs(150),
			)
		},
		timeout,
	)
})

describe('against an in-memory Tevm node', () => {
	let provider: TevmProvider
	const funded = `0x${'ab'.repeat(20)}` as const
	const accountIn = (base: number) =>
		fc.integer({ min: 1, max: 6 }).map((n) => `0x${(base + n).toString(16).padStart(40, '0')}` as `0x${string}`)

	beforeAll(async () => {
		provider = await TevmProvider.createMemoryProvider()
		await provider.tevm.setAccount({
			address: funded,
			balance: 7n,
			nonce: 3n,
			deployedBytecode: '0x602a60005260206000f3',
		})
	})
	afterAll(() => provider?.destroy())

	const readOnly = fc.oneof(
		fc.constant({ method: 'eth_chainId', params: [] as unknown[] }),
		fc.constant({ method: 'eth_blockNumber', params: [] as unknown[] }),
		fc.constant({ method: 'eth_getBalance', params: [funded, 'latest'] as unknown[] }),
		fc.constant({ method: 'eth_getTransactionCount', params: [funded, 'latest'] as unknown[] }),
		fc.constant({ method: 'eth_getCode', params: [funded, 'latest'] as unknown[] }),
		fc.constant({ method: 'eth_call', params: [{ to: funded }, 'latest'] as unknown[] }),
		fc.constant({ method: 'eth_getBalance', params: [] as unknown[] }),
		fc.string({ minLength: 1, maxLength: 12 }).map((name) => ({ method: `missing_${name}`, params: [] as unknown[] })),
	)

	it(
		'answers a batch with exactly one id-preserving response per request, equal to the single-payload answer',
		async () => {
			await fc.assert(
				fc.asyncProperty(
					fc.uniqueArray(fc.record({ id: fc.integer({ min: 1, max: 2 ** 31 }), call: readOnly }), {
						maxLength: 8,
						selector: (entry) => entry.id,
					}),
					async (entries) => {
						vectors++
						const batch: JsonRpcPayload[] = entries.map(({ id, call }) => ({ jsonrpc: '2.0', id, ...call }))
						const responses = await provider._send(batch)
						expect(responses).toHaveLength(batch.length)
						expect(responses.map((response) => response.id).sort()).toEqual(batch.map((request) => request.id).sort())
						for (const request of batch) {
							const single = await provider._send(request)
							expect(single).toHaveLength(1)
							expect(single[0]?.id).toBe(request.id)
							expect(responses.filter((response) => response.id === request.id)).toEqual(single)
						}
					},
				),
				runs(120),
			)
		},
		timeout,
	)

	it(
		'treats EIP-1193 request() as send(), with params defaulting to an empty array',
		async () => {
			await fc.assert(
				fc.asyncProperty(readOnly, async (call) => {
					vectors++
					const [viaRequest, viaSend] = await Promise.allSettled([
						provider.request(call),
						provider.send(call.method, call.params),
					])
					expect(viaRequest.status).toBe(viaSend.status)
					if (viaRequest.status === 'fulfilled' && viaSend.status === 'fulfilled') {
						expect(viaRequest.value).toEqual(viaSend.value)
					} else if (viaRequest.status === 'rejected' && viaSend.status === 'rejected') {
						expect(viaRequest.reason.error?.code).toBe(viaSend.reason.error?.code)
					}
					if (call.params.length === 0) {
						const [bare] = await Promise.allSettled([provider.request({ method: call.method })])
						expect(bare.status).toBe(viaSend.status)
						if (bare.status === 'fulfilled' && viaSend.status === 'fulfilled') expect(bare.value).toEqual(viaSend.value)
					}
				}),
				runs(150),
			)
		},
		timeout,
	)

	it(
		'round-trips every uint256 balance and nonce through the QUANTITY wire format',
		async () => {
			const balance = fc.oneof(
				fc.bigInt({ min: 0n, max: 2n ** 256n - 1n }),
				fc.constantFrom(0n, 1n, 15n, 16n, 255n, 256n, 2n ** 64n - 1n, 2n ** 64n, 2n ** 255n, 2n ** 256n - 1n),
				fc.integer({ min: 0, max: 255 }).map((bits) => 2n ** BigInt(bits)),
			)
			await fc.assert(
				fc.asyncProperty(
					accountIn(0x1000),
					balance,
					fc.integer({ min: 0, max: 2 ** 32 }),
					async (address, wei, nonce) => {
						vectors++
						await provider.tevm.setAccount({ address, balance: wei, nonce: BigInt(nonce) })
						const wire = await provider.send('eth_getBalance', [address, 'latest'])
						expect(wire).toBe(toQuantity(wei))
						expect(wire).toMatch(/^0x(0|[1-9a-f][0-9a-f]*)$/)
						expect(await provider.getBalance(address)).toBe(wei)
						expect(await provider.send('eth_getTransactionCount', [address, 'latest'])).toBe(toQuantity(nonce))
						expect(await provider.getTransactionCount(address)).toBe(nonce)
					},
				),
				runs(120),
			)
		},
		timeout,
	)

	it(
		'never serves a stale read after a write through provider.tevm (cache disabled)',
		async () => {
			const command = fc.oneof(
				fc.record({
					type: fc.constant('set' as const),
					address: accountIn(0x2000),
					wei: fc.bigInt({ min: 0n, max: 2n ** 128n }),
				}),
				fc.record({ type: fc.constant('get' as const), address: accountIn(0x2000) }),
			)
			await fc.assert(
				fc.asyncProperty(fc.array(command, { minLength: 2, maxLength: 16 }), async (commands) => {
					vectors++
					const model = new Map<string, bigint>()
					for (const entry of commands) {
						if (entry.type === 'set') {
							await provider.tevm.setAccount({ address: entry.address, balance: entry.wei })
							model.set(entry.address, entry.wei)
						}
						const expected = model.get(entry.address)
						if (expected !== undefined) expect(await provider.getBalance(entry.address)).toBe(expected)
					}
				}),
				runs(60),
			)
		},
		timeout,
	)

	it(
		'settles every malformed request and keeps serving afterwards',
		async () => {
			const junk = fc.oneof(
				fc.jsonValue(),
				fc.constantFrom<unknown>('0x', '0xzz', 'latest', `0x${'f'.repeat(65)}`, -1, 2 ** 53, {}, [], null),
			)
			const method = fc.oneof(
				fc.constantFrom(
					'eth_getBalance',
					'eth_getCode',
					'eth_getTransactionCount',
					'eth_getStorageAt',
					'eth_call',
					'eth_estimateGas',
					'eth_getBlockByNumber',
					'eth_getBlockByHash',
					'eth_getTransactionByHash',
					'eth_getTransactionReceipt',
					'eth_getLogs',
					'eth_sendRawTransaction',
					'tevm_getAccount',
				),
				fc.string({ maxLength: 16 }),
			)
			await fc.assert(
				fc.asyncProperty(method, fc.array(junk, { maxLength: 3 }), async (name, params) => {
					vectors++
					const [outcome] = await Promise.allSettled([provider.request({ method: name, params })])
					if (outcome.status === 'rejected') expect(outcome.reason).toBeInstanceOf(Error)
					expect(await provider.send('eth_chainId', [])).toBe('0x384')
					expect(await provider.getBalance(funded)).toBe(7n)
				}),
				runs(250),
			)
		},
		timeout,
	)
})

it(
	'checks every topic position even when the transport only returns candidates',
	async () => {
		const topic = fc.constantFrom('a', 'b', 'c')
		const rule = fc.oneof(fc.constant(null), fc.constant(undefined), topic, fc.array(topic, { maxLength: 3 }))
		const word = (value: string) => `0x${value.repeat(64)}`
		const provider = await TevmProvider.createMemoryProvider({})
		try {
			await fc.assert(
				fc.asyncProperty(
					fc.array(rule, { maxLength: 4 }),
					fc.array(fc.array(topic, { maxLength: 4 }), { minLength: 1, maxLength: 8 }),
					async (filter, rows) => {
						vectors++
						const query = filter.map((r) =>
							r === null || r === undefined ? r : typeof r === 'string' ? word(r.toUpperCase()) : r.map(word),
						)
						const expected = rows.flatMap((row, index) => {
							if (row.length < filter.length) return []
							for (const [i, value] of row.entries()) {
								const pattern = filter[i]
								if (pattern?.length && !pattern.includes(value)) return []
							}
							return [index]
						})
						const sent: unknown[] = []
						provider.send = async (method, params) => {
							if (method === 'eth_chainId') return '0x1'
							if (method !== 'eth_getLogs') throw new Error(method)
							sent.push(params)
							return rows.map((row, index) => ({
								address: `0x${'11'.repeat(20)}`,
								blockHash: word('1'),
								transactionHash: word('2'),
								blockNumber: '0x1',
								transactionIndex: '0x0',
								data: '0x',
								removed: false,
								logIndex: toQuantity(index),
								topics: row.map(word),
							}))
						}
						const logs = await provider.getLogs({
							topics: query as (string | string[] | null)[],
							fromBlock: 1,
							toBlock: 1,
						})
						expect(logs.map((log) => log.index)).toEqual(expected)
						expect(sent).toHaveLength(1)
						expect(JSON.stringify(sent)).not.toContain('null')
					},
				),
				runs(300),
			)
		} finally {
			provider.destroy()
		}
	},
	timeout,
)

describe('adapter boundary invariants', () => {
	const request = (id: number): JsonRpcPayload => ({ id, method: 'probe', params: [], jsonrpc: '2.0' })
	const ids = fc.array(fc.nat(), { minLength: 1, maxLength: 16 })

	it(
		'preserves defined JSON error data without copying nested values',
		async () => {
			await fc.assert(
				fc.asyncProperty(fc.nat(), fc.integer(), fc.string(), fc.jsonValue(), async (id, code, message, data) => {
					vectors++
					const provider = new TevmProvider({
						send: (req: JsonRpcPayload) =>
							req.method === 'eth_chainId' ? answerChainId(req) : Promise.reject({ code, message, data }),
						sendBulk: async () => [],
					} as never)
					try {
						const [reply] = await provider._send(request(id))
						expect(reply).toStrictEqual({ id, method: 'probe', jsonrpc: '2.0', error: { code, message, data } })
						expect(reply && 'error' in reply && reply.error.data).toBe(data)
					} finally {
						provider.destroy()
					}
				}),
				runs(100),
			)
		},
		timeout,
	)

	it(
		'forwards out-of-order mixed bulk responses without normalizing their sequence',
		async () => {
			await fc.assert(
				fc.asyncProperty(ids, async (values) => {
					vectors++
					const batch = values.map(request)
					const replies = values
						.map((id, index) =>
							index % 2 === 0 ? { id, result: index } : { id, error: { code: -32000, message: String(index) } },
						)
						.reverse()
					const provider = new TevmProvider({
						send: answerChainId,
						sendBulk: async (received: JsonRpcPayload[]) => {
							expect(received).toBe(batch)
							return replies
						},
					} as never)
					try {
						expect(await provider._send(batch)).toBe(replies)
					} finally {
						provider.destroy()
					}
				}),
				runs(100),
			)
		},
		timeout,
	)

	it(
		'propagates a bulk rejection by identity without retrying individual requests',
		async () => {
			await fc.assert(
				fc.asyncProperty(ids, fc.jsonValue(), async (values, data) => {
					vectors++
					const failure = { data }
					const attempts: string[] = []
					const provider = new TevmProvider({
						send: (req: JsonRpcPayload) => {
							if (req.method !== 'eth_chainId') attempts.push(req.method)
							return answerChainId(req)
						},
						sendBulk: () => {
							attempts.push('bulk')
							throw failure
						},
					} as never)
					try {
						await expect(provider._send(values.map(request))).rejects.toBe(failure)
						expect(attempts).toEqual(['bulk'])
					} finally {
						provider.destroy()
					}
				}),
				runs(80),
			)
		},
		timeout,
	)

	it(
		'preserves named EIP-1193 params across overlapping calls',
		async () => {
			const provider = new TevmProvider({
				send: (req: JsonRpcPayload) =>
					req.method === 'eth_chainId' ? answerChainId(req) : { id: req.id, result: req.params },
				sendBulk: async () => [],
			} as never)
			try {
				const params = fc.record({ address: fc.string(), options: fc.jsonValue() })
				await fc.assert(
					fc.asyncProperty(fc.array(params, { minLength: 2, maxLength: 6 }), async (inputs) => {
						vectors++
						const replies = await Promise.all(inputs.map((params) => provider.request({ method: 'probe', params })))
						expect(replies).toStrictEqual(inputs)
					}),
					runs(80),
				)
			} finally {
				provider.destroy()
			}
		},
		timeout,
	)

	it(
		'sends exactly the concrete prefix despite arbitrary suffix constraints',
		async () => {
			const sent: unknown[] = []
			const provider = new TevmProvider({
				send: (req: JsonRpcPayload) => {
					if (req.method === 'eth_chainId') return answerChainId(req)
					sent.push(req.params)
					return { id: req.id, result: [] }
				},
				sendBulk: async () => [],
			} as never)
			try {
				const word = fc.nat().map((n) => `0x${n.toString(16).padStart(64, '0')}`)
				const prefix = fc.array(word, { maxLength: 2 })
				const suffix = fc.oneof(word, fc.array(word, { maxLength: 3 }))
				await fc.assert(
					fc.asyncProperty(prefix, fc.boolean(), suffix, fc.nat(10000), async (pre, empty, post, block) => {
						vectors++
						sent.length = 0
						const topics = [...pre, empty ? [] : null, post]
						await provider.getLogs({ fromBlock: block, toBlock: block + 1, topics })
						// Ethers omits the topics field for a fully unconstrained prefix.
						const range = { fromBlock: toQuantity(block), toBlock: toQuantity(block + 1) }
						expect(sent).toEqual([[pre.length ? { ...range, topics: pre } : range]])
					}),
					runs(120),
				)
			} finally {
				provider.destroy()
			}
		},
		timeout,
	)
})
