import { readFileSync } from 'node:fs'
import { toBeHex } from 'ethers'
import { createTransport } from 'viem'
import { Contract, TevmProvider } from '../../../src/index.js'

export const fixture = JSON.parse(readFileSync(new URL('../build/BandPool.json', import.meta.url), 'utf8'))
export const pool = `0x${'00'.repeat(18)}b001`
export const trader = `0x${'00'.repeat(18)}7001`
export const DEPTH_SLOT = 1n
export const E18 = 10n ** 18n

/** Storage of a pool with 24 bands of falling price. */
export const poolStorage = () => {
	const slots = { 0: 30n, 1: 10_000n }
	for (let i = 0; i < 24; i++) {
		slots[2 + i] = BigInt(1_000 + 137 * i) * E18
		slots[26 + i] = (2_000n * E18 * BigInt(1_000 - 9 * i)) / 1_000n
	}
	return Object.fromEntries(Object.entries(slots).map(([slot, value]) => [toBeHex(slot, 32), toBeHex(value, 32)]))
}

export const installPool = (provider) =>
	provider.tevm.setAccount({
		address: pool,
		balance: 7n,
		nonce: 1n,
		deployedBytecode: fixture.runtime,
		stateDiff: poolStorage(),
	})

export const createPoolProvider = async () => {
	const provider = await TevmProvider.createMemoryProvider()
	await installPool(provider)
	return { provider, contract: new Contract(pool, fixture.abi, provider) }
}

/** Evenly spaced bigints from `from` to `to`, inclusive. */
export const range = (from, to, count) =>
	Array.from({ length: count }, (_, i) => from + ((to - from) * BigInt(i)) / BigInt(Math.max(count - 1, 1)))

/**
 * A local stand-in for a remote RPC at block 0: answers after a fixed delay and records traffic, so
 * fork numbers need no network. Accounts and slots come from plain tables, because asking the source
 * node costs about 30 ms of CPU per request and would swamp the delay being modelled. Proofs carry
 * no trie nodes because Tevm ignores them.
 */
export const delayedUpstream = async (source, delayMs, storage = {}) => {
	const slots = new Map(Object.entries({ ...poolStorage(), ...storage }).map(([slot, value]) => [BigInt(slot), value]))
	const account = await source.tevm.getAccount({ address: pool })
	const [chainId, block] = [
		await source.send('eth_chainId', []),
		await source.send('eth_getBlockByNumber', ['0x0', false]),
	]
	const zero = `0x${'00'.repeat(32)}`
	const answer = {
		eth_chainId: () => chainId,
		eth_getBlockByNumber: () => block,
		eth_getCode: ([address]) => (BigInt(address) === BigInt(pool) ? fixture.runtime : '0x'),
		eth_getStorageAt: ([address, slot]) => (BigInt(address) === BigInt(pool) && slots.get(BigInt(slot))) || zero,
		eth_getProof: ([address]) => {
			const known = BigInt(address) === BigInt(pool)
			return {
				address,
				accountProof: [],
				storageProof: [],
				balance: known ? toBeHex(account.balance) : '0x0',
				nonce: known ? toBeHex(account.nonce) : '0x0',
				codeHash: known ? account.codeHash : zero,
				storageHash: known ? account.storageRoot : zero,
			}
		},
	}
	const stats = { requests: 0, active: 0, peak: 0 }
	const request = async ({ method, params }) => {
		if (!answer[method]) throw new Error(`Unexpected upstream method ${method}`)
		stats.requests++
		stats.peak = Math.max(stats.peak, ++stats.active)
		await new Promise((resolve) => setTimeout(resolve, delayMs))
		stats.active--
		return answer[method](params)
	}
	return {
		stats,
		transport: createTransport({ key: 'delayed', name: 'delayed', type: 'delayed', request, retryCount: 0 }),
	}
}
