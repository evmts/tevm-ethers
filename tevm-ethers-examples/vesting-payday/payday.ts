import { Contract } from '@tevm/ethers'
import { type ContractRunner, type ErrorDescription, encodeBytes32String, type Interface, isError } from 'ethers'
import { vaultAbi } from './abi.ts'

// The payday job. It uses only the ethers contract API and whatever signer it is given, so the same
// function can be rehearsed in process and then pointed at a live network.

export type Hex = `0x${string}`

/** The vault as a typed contract: method names, arguments and results come from `vaultAbi`. */
export const connectVault = (address: string, runner: ContractRunner) => new Contract(address, vaultAbi, runner)
export type Vault = ReturnType<typeof connectVault>

export const grantKey = (id: string) => encodeBytes32String(id) as Hex

export type PaydayResult = {
	paid: { id: string; amount: bigint }[]
	/** Set when the vault ran dry. Grants after this one were not attempted. */
	shortfall?: { id: string; needed: bigint; available: bigint }
}

/** Releases every grant that has something due, in order, and stops at the first one the vault cannot cover. */
export async function runPayday(vault: Vault, grantIds: string[]): Promise<PaydayResult> {
	const paid: PaydayResult['paid'] = []
	for (const id of grantIds) {
		const key = grantKey(id)
		const amount = await vault.releasable(key)
		if (amount === 0n) continue
		try {
			// Tevm estimates exactly the gas used, but `release` also calls the token, and a nested call
			// only receives 63/64 of the gas left. Without a margin the transaction runs out and reverts.
			const estimate = await vault.release.estimateGas(key)
			const transaction = await vault.release.send(key, { gasLimit: (estimate * 120n) / 100n })
			await transaction.wait()
		} catch (error) {
			const revert = decodeRevert(vault.interface, error)
			if (revert?.name !== 'VaultShortfall') throw error
			return { paid, shortfall: { id, needed: revert.args.needed, available: revert.args.available } }
		}
		paid.push({ id, amount })
	}
	return { paid }
}

/**
 * Decodes a custom error from a failed ethers call.
 *
 * Most nodes return the revert data as a hex string, which ethers exposes as `error.data`. Tevm
 * returns it one level deeper, so ethers says "missing revert data" and leaves `error.data` null,
 * but the bytes are still on `error.info`.
 */
export function decodeRevert(contract: Interface, error: unknown): ErrorDescription | null {
	if (!isError(error, 'CALL_EXCEPTION')) return null
	const data = error.data ?? error.info?.error?.data?.data
	return typeof data === 'string' ? contract.parseError(data) : null
}
