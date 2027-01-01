// Product video example: test an ERC-20 allowance with ethers and no RPC server.
// Run from the tevm-ethers root after `pnpm install && pnpm build`:
//   node experiments/videos/tevm-ethers/examples/allowance.mjs
import assert from 'node:assert/strict'
import { ERC20 } from '@tevm/contract'
import { Contract, TevmProvider } from '@tevm/ethers'
import { PREFUNDED_PRIVATE_KEYS } from '@tevm/utils'
import { ContractFactory, Wallet } from 'ethers'

const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
try {
	const owner = new Wallet(PREFUNDED_PRIVATE_KEYS[0], provider)
	const spender = new Wallet(PREFUNDED_PRIVATE_KEYS[1], provider)
	console.log('chainId   ', await provider.send('eth_chainId', []))
	console.log('block     ', await provider.getBlockNumber())

	const factory = new ContractFactory(ERC20.abi, ERC20.bytecode, owner)
	const deployed = await factory.deploy('Demo Token', 'DEMO')
	await deployed.deploymentTransaction().wait()
	const token = new Contract(await deployed.getAddress(), ERC20.abi, owner)
	console.log('token     ', await token.name())
	console.log('before    ', await token.allowance(owner.address, spender.address))

	const tx = await token.approve(spender.address, 42n)
	const receipt = await tx.wait()
	const after = await token.allowance(owner.address, spender.address)
	console.log('status    ', receipt.status)
	console.log('after     ', after)
	assert.equal(receipt.status, 1)
	assert.equal(after, 42n)

	const [event] = await token.queryFilter(token.filters.Approval(owner.address, spender.address), receipt.blockNumber)
	console.log('event     ', event.eventName, event.args.value)
	assert.equal(event.args.value, 42n)

	// The negative check: spending 43 against an allowance of 42 must revert.
	const asSpender = new Contract(token.target, ERC20.abi, spender)
	const error = await asSpender.transferFrom.staticCall(owner.address, spender.address, 43n).then(
		() => assert.fail('transferFrom(43) should revert'),
		(reason) => reason,
	)
	// Tevm nests the revert bytes at error.data.data, one level deeper than ethers decodes by itself.
	const revert = asSpender.interface.parseError(error.info.error.data.data)
	console.log('overspend ', revert?.name, revert?.args.toArray().slice(1))
	console.log('raw code  ', error.code)
	assert.equal(revert?.name, 'ERC20InsufficientAllowance')
	assert.deepEqual(revert.args.toArray().slice(1), [42n, 43n])

	console.log('blocks    ', await provider.getBlockNumber())
	console.log('OK: all checks passed')
} finally {
	provider.destroy()
}
