import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { ERC20 } from '@tevm/contract'
import * as esm from '@tevm/ethers'
import { PREFUNDED_PRIVATE_KEYS } from '@tevm/utils'
import { ContractFactory, Wallet } from 'ethers'

const require = createRequire(import.meta.url)
const recipient = '0x0000000000000000000000000000000000001234'

for (const [format, { Contract, Interface, TevmProvider }] of [
	['ESM', esm],
	['CommonJS', require('@tevm/ethers')],
]) {
	test(`${format} consumer deploys a contract and reads its state and logs`, async (t) => {
		const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
		try {
			const wallet = new Wallet(PREFUNDED_PRIVATE_KEYS[0], provider)
			const iface = new Interface(ERC20.abi)
			const factory = new ContractFactory(iface, ERC20.bytecode, wallet)
			const deployment = await factory.deploy('End-to-End Token', 'E2E')
			const deploymentReceipt = await deployment.deploymentTransaction().wait()
			assert.equal(deploymentReceipt.status, 1)
			const token = new Contract(await deployment.getAddress(), iface, wallet)
			assert.equal(await token.name(), 'End-to-End Token')
			assert.equal(await token.allowance(wallet.address, recipient), 0n)
			assert.equal(await token.approve.staticCall(recipient, 42n), true)

			const approval = await token.approve(recipient, 42n)
			const receipt = await approval.wait()
			assert.equal(receipt.status, 1)
			assert.equal(receipt.hash, approval.hash)
			assert.equal(await token.allowance(wallet.address, recipient), 42n)
			const [event] = await token.queryFilter(token.filters.Approval(wallet.address, recipient), receipt.blockNumber)
			assert.equal(event.transactionHash, approval.hash)
			assert.deepEqual(event.args.toArray(), [wallet.address, recipient, 42n])

			const address = await token.getAddress()
			const bounds = [receipt.blockNumber, receipt.blockNumber]
			await t.test('queryFilter by name decodes the non-indexed amount', async () => {
				const [log] = await token.queryFilter('Approval', ...bounds)
				assert.equal(log.args.value, 42n)
				assert.equal(log.args.owner, wallet.address)
				assert.equal(log.args.spender, recipient)
			})
			await t.test('indexed filters exclude the reverse approval', async () => {
				assert.deepEqual(await token.queryFilter(token.filters.Approval(recipient, wallet.address), ...bounds), [])
			})
			await t.test('a wildcard owner still checks the spender', async () => {
				const [match] = await token.queryFilter(token.filters.Approval(null, recipient), ...bounds)
				assert.equal(match.transactionHash, approval.hash)
				assert.deepEqual(await token.queryFilter(token.filters.Approval(null, wallet.address), ...bounds), [])
			})
			await t.test('block bounds exclude a later transaction', async () => {
				assert.deepEqual(
					await token.queryFilter('Approval', deploymentReceipt.blockNumber, deploymentReceipt.blockNumber),
					[],
				)
			})
			await t.test('wildcard logs preserve the mined event signature', async () => {
				const [log] = await token.queryFilter('*', ...bounds)
				assert.equal(log.eventSignature, 'Approval(address,address,uint256)')
			})
			await t.test('Contract.from reads through the supplied provider', async () => {
				const reader = Contract.from(address, iface, provider)
				assert.equal(await reader.symbol(), 'E2E')
			})
			await t.test('buildClass attaches a new reader to deployed state', async () => {
				const Token = Contract.buildClass(ERC20.abi)
				assert.equal(await new Token(address, provider).allowance(wallet.address, recipient), 42n)
			})
			await t.test('Interface.from decodes the mined transaction input', async () => {
				const tx = await provider.getTransaction(approval.hash)
				const parsed = Interface.from(ERC20.abi).parseTransaction(tx)
				assert.equal(parsed.name, 'approve')
				assert.deepEqual(parsed.args.toArray(), [recipient, 42n])
			})
			await t.test('read overrides select the approval block', async () => {
				assert.equal(await token.allowance(wallet.address, recipient, { blockTag: receipt.blockNumber }), 42n)
			})
			await t.test('static calls with overrides leave the allowance unchanged', async () => {
				assert.equal(await token.approve.staticCall(recipient, 99n, { gasLimit: 100000n }), true)
				assert.equal(await token.allowance(wallet.address, recipient), 42n)
			})
			await t.test('a provider-only connection cannot send a write', async () => {
				await assert.rejects(token.connect(provider).approve(recipient, 0n), { code: 'UNSUPPORTED_OPERATION' })
				assert.equal(await token.allowance(wallet.address, recipient), 42n)
			})
		} finally {
			provider.destroy()
		}
	})
}
