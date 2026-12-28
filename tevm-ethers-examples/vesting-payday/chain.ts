import { readFileSync } from 'node:fs'
import { ERC20 } from '@tevm/contract'
import { Contract, TevmProvider } from '@tevm/ethers'
import { ContractFactory, parseEther, parseUnits, Wallet } from 'ethers'
import { vaultAbi } from './abi.ts'
import { compileVault } from './compile.ts'
import { connectVault, grantKey, type Hex } from './payday.ts'

export type Plan = {
	vaultFunding: string
	paydayEveryDays: number
	grants: { id: string; role: string; payee: Hex; total: string; cliffDays: number; durationDays: number }[]
}

export const plan: Plan = JSON.parse(readFileSync(new URL('grants.json', import.meta.url), 'utf8'))

/** Starts an in-process chain with the pay token and a vault holding `funding` tokens. */
export async function openVault(funding: bigint) {
	const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
	const operator = Wallet.createRandom(provider)
	await provider.tevm.setAccount({ address: operator.address as Hex, balance: parseEther('1') })

	const deployedToken = await new ContractFactory(ERC20.abi, ERC20.bytecode, operator).deploy('Larkfield Pay', 'PAY')
	await deployedToken.waitForDeployment()
	const token = new Contract(await deployedToken.getAddress(), ERC20.abi, provider)

	const grants = plan.grants.map((grant) => ({
		...grant,
		id: grantKey(grant.id),
		total: parseUnits(grant.total),
	}))
	const deployedVault = await new ContractFactory(vaultAbi, compileVault(), operator).deploy(token, grants)
	await deployedVault.waitForDeployment()
	const vault = connectVault(await deployedVault.getAddress(), operator)

	// ERC20 has no mint function. `deal` writes the balance straight into the token's storage.
	await provider.tevm.deal({
		erc20: (await token.getAddress()) as Hex,
		account: (await vault.getAddress()) as Hex,
		amount: funding,
	})
	return { provider, token, vault }
}

/**
 * Moves the chain clock forward to `timestamp`.
 *
 * Tevm does not implement `evm_increaseTime` or `evm_setNextBlockTimestamp`. `interval` is the gap
 * between blocks mined by one call, so mining two blocks makes a single jump of that size.
 */
export async function advanceTo(provider: TevmProvider, timestamp: bigint) {
	const head = await provider.getBlock('latest')
	if (!head) throw new Error('The chain has no latest block')
	await provider.tevm.mine({ blockCount: 2, interval: Number(timestamp) - head.timestamp })
}
