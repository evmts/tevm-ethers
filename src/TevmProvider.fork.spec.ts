import { keccak256, Wallet } from 'ethers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Contract } from './contract/index.js'
import { TevmProvider } from './TevmProvider.js'

/**
 * Offline fork coverage. The upstream is a hand-written JSON-RPC server whose state differs at every
 * block, so each expected value names both the account and the block it must have been read from.
 */
const chainId = 0x1234
const pinnedBlock = 99
const headBlock = 100

// `SLOAD(0)` and return it as a uint256, whatever the calldata.
const code = '0x60005460005260206000f3'
const storeAbi = [
	{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] },
] as const
const store = `0x${'99'.repeat(20)}` as const
const recipient = `0x${'42'.repeat(20)}` as const
const sender = new Wallet(`0x${'11'.repeat(32)}`)

const slotKey = (slot: number) => `0x${slot.toString(16).padStart(64, '0')}` as const
const quantity = (value: bigint | number) => `0x${value.toString(16)}`

type Account = { balance: bigint; nonce: number; code: string; slots: Record<string, bigint> }
const stateAt: Record<number, Record<string, Account>> = {
	[pinnedBlock]: {
		[store]: { balance: 990n, nonce: 9, code, slots: { [slotKey(0)]: 9_900n, [slotKey(1)]: 9_901n } },
		[sender.address.toLowerCase()]: { balance: 5n * 10n ** 18n, nonce: 7, code: '0x', slots: {} },
	},
	[headBlock]: {
		[store]: { balance: 1_000n, nonce: 10, code, slots: { [slotKey(0)]: 10_000n, [slotKey(1)]: 10_001n } },
		[sender.address.toLowerCase()]: { balance: 1n, nonce: 8, code: '0x', slots: {} },
	},
}
const missing: Account = { balance: 0n, nonce: 0, code: '0x', slots: {} }

const emptyTrie = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421'
const blockJson = (number: number) => ({
	number: quantity(number),
	hash: `0x${number.toString(16).padStart(64, 'b')}`,
	parentHash: `0x${(number - 1).toString(16).padStart(64, 'b')}`,
	mixHash: slotKey(0),
	nonce: '0x0000000000000000',
	sha3Uncles: '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347',
	logsBloom: `0x${'00'.repeat(256)}`,
	transactionsRoot: emptyTrie,
	stateRoot: emptyTrie,
	receiptsRoot: emptyTrie,
	miner: `0x${'00'.repeat(20)}`,
	difficulty: '0x0',
	totalDifficulty: '0x0',
	extraData: '0x',
	size: '0x220',
	gasLimit: quantity(30_000_000),
	gasUsed: '0x0',
	timestamp: quantity(1_800_000_000 + number),
	baseFeePerGas: '0x7',
	transactions: [],
	uncles: [],
})

type Call = { method: string; params: readonly unknown[] }

/** A deterministic upstream. Any method that is not a known read throws, and every call is recorded. */
const createUpstream = (beforeAnswer: (call: Call) => Promise<void> = async () => {}) => {
	const calls: Call[] = []
	const blockOf = (tag: unknown) => (tag === 'latest' ? headBlock : Number(tag))
	const accountAt = (address: unknown, tag: unknown) =>
		stateAt[blockOf(tag)]?.[String(address).toLowerCase()] ?? missing
	const answer = ({ method, params }: Call): unknown => {
		switch (method) {
			case 'eth_chainId':
				return quantity(chainId)
			case 'eth_blockNumber':
				return quantity(headBlock)
			case 'eth_getBlockByNumber':
				return blockJson(blockOf(params[0]))
			case 'eth_getCode':
				return accountAt(params[0], params[1]).code
			case 'eth_getStorageAt':
				return slotKey(Number(accountAt(params[0], params[2]).slots[String(params[1])] ?? 0n))
			case 'eth_getProof': {
				const account = accountAt(params[0], params[2])
				return {
					address: params[0],
					balance: quantity(account.balance),
					nonce: quantity(account.nonce),
					codeHash: keccak256(account.code),
					storageHash: emptyTrie,
					accountProof: [],
					storageProof: [],
				}
			}
			case 'eth_getTransactionByHash':
			case 'eth_getTransactionReceipt':
				return null // Nothing sent to the fork exists upstream.
			default:
				throw new Error(`Unexpected upstream call: ${method}`)
		}
	}
	const request = async ({ method, params = [] }: { method: string; params?: readonly unknown[] }) => {
		const call = { method, params }
		calls.push(call)
		await beforeAnswer(call)
		return answer(call)
	}
	return { calls, transport: { request } as never }
}

const readSlot = (provider: TevmProvider, slot: number) =>
	provider.send('eth_getStorageAt', [store, slotKey(slot), 'latest'])

const createFork = async (
	upstream: ReturnType<typeof createUpstream>,
	{ blockTag }: { blockTag?: bigint } = { blockTag: BigInt(pinnedBlock) },
) => {
	const provider = await TevmProvider.createMemoryProvider({
		fork: { transport: upstream.transport, ...(blockTag === undefined ? {} : { blockTag }) },
		miningConfig: { type: 'auto' },
	})
	onTestFinished(() => provider.destroy())
	return provider
}

describe('TevmProvider.createMemoryProvider with a fork', () => {
	it('reads every kind of state at the pinned block instead of the upstream head', async () => {
		const provider = await createFork(createUpstream())

		expect((await provider.getNetwork()).chainId).toBe(BigInt(chainId))
		expect(await provider.getBlockNumber()).toBe(pinnedBlock)
		expect((await provider.getBlock('latest'))?.timestamp).toBe(1_800_000_099)
		expect(await provider.getBalance(store)).toBe(990n)
		expect(await provider.getTransactionCount(store)).toBe(9)
		expect(await readSlot(provider, 1)).toBe(slotKey(9_901))
		expect(await new Contract(store, storeAbi, provider).value()).toBe(9_900n)
	})

	it('adopts the upstream head when no block is pinned', async () => {
		const provider = await createFork(createUpstream(), {})

		expect(await provider.getBlockNumber()).toBe(headBlock)
		expect(await provider.getBalance(store)).toBe(1_000n)
		expect(await new Contract(store, storeAbi, provider).value()).toBe(10_000n)
	})

	it('resolves only after the fork block has arrived', async () => {
		let release = () => {}
		let reached = () => {}
		const released = new Promise<void>((resolve) => {
			release = resolve
		})
		const blockRequested = new Promise<void>((resolve) => {
			reached = resolve
		})
		const upstream = createUpstream(async ({ method }) => {
			if (method !== 'eth_getBlockByNumber') return
			reached()
			await released
		})
		let settled = false
		const pending = createFork(upstream).finally(() => {
			settled = true
		})
		await blockRequested
		await new Promise((resolve) => setImmediate(resolve))
		expect(settled).toBe(false)

		release()
		expect(await (await pending).getBlockNumber()).toBe(pinnedBlock)
	})

	it('mines a signed transaction on top of the forked nonce, balance and chain id', async () => {
		const provider = await createFork(createUpstream())
		const wallet = sender.connect(provider)

		const transaction = await wallet.sendTransaction({ to: recipient, value: 10n ** 18n })
		const receipt = await transaction.wait()

		expect(transaction.nonce).toBe(7)
		expect(transaction.chainId).toBe(BigInt(chainId))
		expect(receipt).toMatchObject({ status: 1, blockNumber: pinnedBlock + 1, from: sender.address })
		expect(await provider.getBlockNumber()).toBe(pinnedBlock + 1)
		expect(await provider.getTransactionCount(sender.address)).toBe(8)
		expect(await provider.getBalance(recipient)).toBe(10n ** 18n)
		// EIP-1559 charge, computed from the mined block instead of trusting the receipt's own price.
		const baseFee = (await provider.getBlock('latest'))?.baseFeePerGas ?? 0n
		const fee = 21_000n * (baseFee + (transaction.maxPriorityFeePerGas ?? 0n))
		expect(fee).toBeGreaterThan(0n)
		expect(await provider.getBalance(sender.address)).toBe(4n * 10n ** 18n - fee)
	})

	it('keeps local writes local: they shadow the fork, leave other state intact and never go upstream', async () => {
		const upstream = createUpstream()
		const written = await createFork(upstream)
		const untouched = await createFork(upstream)

		await written.tevm.setAccount({ address: store, balance: 5n, stateDiff: { [slotKey(0)]: slotKey(77) } })

		expect(await written.getBalance(store)).toBe(5n)
		expect(await new Contract(store, storeAbi, written).value()).toBe(77n)
		expect(await written.getTransactionCount(store)).toBe(9)
		expect(await readSlot(written, 1)).toBe(slotKey(9_901))

		expect(await untouched.getBalance(store)).toBe(990n)
		expect(await new Contract(store, storeAbi, untouched).value()).toBe(9_900n)
		expect(upstream.calls.filter(({ method }) => !/^eth_(chainId|blockNumber|get\w+)$/.test(method))).toEqual([])
	})

	it('fetches lazily and serves repeated reads without another upstream round trip', async () => {
		const upstream = createUpstream()
		const provider = await createFork(upstream)
		const readsOfStore = () => upstream.calls.filter(({ params }) => params[0] === store).length
		const contract = new Contract(store, storeAbi, provider)

		expect(readsOfStore()).toBe(0)
		expect([await provider.getBalance(store), await contract.value()]).toEqual([990n, 9_900n])
		const afterFirstRead = readsOfStore()
		expect(afterFirstRead).toBeGreaterThan(0)
		expect([await provider.getBalance(store), await contract.value()]).toEqual([990n, 9_900n])
		expect(readsOfStore()).toBe(afterFirstRead)
	})

	it('restores the latest fork writes and untouched upstream fields without an upstream', async () => {
		const source = await createFork(createUpstream())
		await source.tevm.setAccount({ address: store, balance: 5n, stateDiff: { [slotKey(0)]: slotKey(77) } })
		await source.tevm.setAccount({ address: store, balance: 6n, stateDiff: { [slotKey(0)]: slotKey(88) } })
		const { state } = await source.tevm.dumpState()

		const restored = await TevmProvider.createMemoryProvider({})
		onTestFinished(() => restored.destroy())
		await restored.tevm.loadState({ state })

		// The balance and slot were written locally; the nonce and bytecode were only ever upstream.
		expect(await restored.getBalance(store)).toBe(6n)
		expect(await new Contract(store, storeAbi, restored).value()).toBe(88n)
		expect(await restored.getTransactionCount(store)).toBe(9)
	})
})
