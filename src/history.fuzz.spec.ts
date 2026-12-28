import { toBeHex } from 'ethers'
import * as fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { TevmProvider } from './TevmProvider.js'

/**
 * Model-based fuzzing of state histories against a real in-memory node: partial writes, mining,
 * checkpoints (`tevm.dumpState`) and rollbacks (`tevm.loadState`) in any order.
 *
 * `FUZZ_RUNS` scales the number of generated histories (default 1). On failure fast-check prints the
 * seed and the minimized history, and the assertion names the failing step. `FUZZ_SEED` replays a run.
 */
const scale = Number(process.env['FUZZ_RUNS'] ?? 1)
const seed = Number(process.env['FUZZ_SEED'] ?? 20261227)
const numRuns = Math.max(1, Math.round(15 * scale))
const timeout = 120_000 * Math.max(1, scale)

let vectors = 0
afterAll(() => console.log(`FUZZ_VECTORS src/history.fuzz.spec.ts ${vectors}`))

type Hex = `0x${string}`
type Account = { balance: bigint; nonce: bigint; word: bigint }
type Checkpoint = { state: Awaited<ReturnType<TevmProvider['tevm']['dumpState']>>['state']; accounts: Account[] }
type Command =
	| { type: 'write'; target: number; change: Partial<Account> }
	| { type: 'mine'; blocks: number }
	| { type: 'checkpoint' }
	| { type: 'rollback'; pick: number }

const addresses: Hex[] = [`0x${'a1'.repeat(20)}`, `0x${'b2'.repeat(20)}`]
const slot: Hex = `0x${'00'.repeat(32)}`
/** Returns storage slot 0, so `eth_call` observes the same word as `eth_getStorageAt`. */
const deployedBytecode: Hex = '0x60005460005260206000f3'
const maxWord = 2n ** 256n - 1n

const change: fc.Arbitrary<Partial<Account>> = fc.oneof(
	fc.record({ balance: fc.bigInt({ min: 0n, max: maxWord }) }),
	fc.record({ nonce: fc.bigInt({ min: 0n, max: 2n ** 32n }) }),
	fc.record({ word: fc.bigInt({ min: 1n, max: maxWord }) }),
)
const command: fc.Arbitrary<Command> = fc.oneof(
	{
		weight: 4,
		arbitrary: fc.record({ type: fc.constant('write' as const), target: fc.nat(addresses.length - 1), change }),
	},
	{ weight: 2, arbitrary: fc.record({ type: fc.constant('mine' as const), blocks: fc.integer({ min: 1, max: 3 }) }) },
	{ weight: 2, arbitrary: fc.record({ type: fc.constant('checkpoint' as const) }) },
	{ weight: 2, arbitrary: fc.record({ type: fc.constant('rollback' as const), pick: fc.nat(20) }) },
)

const write = (provider: TevmProvider, address: Hex, { word, ...fields }: Partial<Account>, code?: Hex) =>
	provider.tevm.setAccount({
		address,
		...fields,
		...(word === undefined ? {} : { stateDiff: { [slot]: toBeHex(word, 32) as Hex } }),
		...(code === undefined ? {} : { deployedBytecode: code }),
	})

/** Reads everything the model tracks through the public ethers API. */
const observe = async (provider: TevmProvider) => {
	const accounts = []
	for (const address of addresses) {
		accounts.push({
			balance: await provider.getBalance(address),
			nonce: BigInt(await provider.getTransactionCount(address)),
			word: BigInt(await provider.send('eth_getStorageAt', [address, slot, 'latest'])),
			executedWord: BigInt(await provider.call({ to: address })),
			code: await provider.getCode(address),
		})
	}
	return { height: await provider.getBlockNumber(), accounts }
}

describe('state histories', () => {
	it(
		'reads match the model after every write, mined block, checkpoint and rollback',
		async () => {
			await fc.assert(
				fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 12 }), async (history) => {
					vectors++
					const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'manual' } })
					try {
						let accounts: Account[] = addresses.map((_, index) => ({ balance: 0n, nonce: 0n, word: BigInt(index + 1) }))
						let height = await provider.getBlockNumber()
						const checkpoints: Checkpoint[] = []

						const check = async (label: string) =>
							expect(await observe(provider), `seed ${seed}, ${label}`).toEqual({
								height,
								accounts: accounts.map((account) => ({
									...account,
									executedWord: account.word,
									code: deployedBytecode,
								})),
							})
						const save = async () => {
							const { state } = await provider.tevm.dumpState()
							checkpoints.push({ state, accounts: structuredClone(accounts) })
						}
						// Loading state replaces accounts only: the chain keeps the blocks mined since the checkpoint.
						const restore = async (checkpoint: Checkpoint) => {
							await provider.tevm.loadState({ state: checkpoint.state })
							accounts = structuredClone(checkpoint.accounts)
						}

						for (const [index, address] of addresses.entries()) {
							await write(provider, address, accounts[index] ?? {}, deployedBytecode)
						}
						await save()
						await check('initial state')

						for (const [index, step] of history.entries()) {
							if (step.type === 'write') {
								await write(provider, addresses[step.target] as Hex, step.change)
								accounts = accounts.map((account, i) => (i === step.target ? { ...account, ...step.change } : account))
							} else if (step.type === 'mine') {
								await provider.tevm.mine({ blockCount: step.blocks })
								height += step.blocks
							} else if (step.type === 'checkpoint') {
								await save()
							} else {
								await restore(checkpoints[step.pick % checkpoints.length] as Checkpoint)
							}
							await check(`step ${index}: ${fc.stringify(step)}`)
						}

						// Every checkpoint must survive the whole history, including earlier rollbacks past it.
						for (const [index, checkpoint] of [...checkpoints.entries()].reverse()) {
							await restore(checkpoint)
							await check(`final rollback to checkpoint ${index}`)
						}
					} finally {
						provider.destroy()
					}
				}),
				{ seed, numRuns },
			)
		},
		timeout,
	)
})
