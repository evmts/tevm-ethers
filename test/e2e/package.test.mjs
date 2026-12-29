import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { ERC20 } from '@tevm/contract'
import * as esm from '@tevm/ethers'
import { PREFUNDED_PRIVATE_KEYS } from '@tevm/utils'
import { ContractFactory, verifyMessage, Wallet } from 'ethers'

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
			await t.test('the deployment address hosts the runtime used by a second provider', async () => {
				const reader = new TevmProvider(provider.tevm)
				try {
					assert.equal(await reader.getCode(address), await token.getDeployedCode())
					assert.equal(await token.connect(reader).allowance(wallet.address, recipient), 42n)
				} finally {
					reader.destroy()
				}
			})
			await t.test('receipt lookup preserves the emitting contract and indexed topics', async () => {
				const mined = await provider.getTransactionReceipt(approval.hash)
				const [log] = mined.logs
				assert.equal(log.address, address)
				assert.equal(log.blockHash, receipt.blockHash)
				assert.deepEqual([...log.topics], iface.encodeFilterTopics('Approval', [wallet.address, recipient]))
				assert.equal(iface.parseLog(log).args.value, 42n)
			})
			await t.test('a transaction recovered from its block retains approval calldata', async () => {
				const block = await provider.getBlock(receipt.blockNumber)
				const tx = await block.getTransaction(approval.hash)
				assert.equal(tx.to, address)
				assert.equal(tx.from, wallet.address)
				assert.equal(tx.data, iface.encodeFunctionData('approve', [recipient, 42n]))
			})
			await t.test('a populated read can be replayed through EIP-1193', async () => {
				const { to, data } = await token.allowance.populateTransaction(wallet.address, recipient)
				const raw = await provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] })
				assert.deepEqual(iface.decodeFunctionResult('allowance', raw).toArray(), [42n])
			})
			await t.test('estimating a write leaves both the allowance and chain height unchanged', async () => {
				assert.ok((await token.approve.estimateGas(recipient, 7n)) > 21000n)
				assert.equal(await token.allowance(wallet.address, recipient), 42n)
				assert.equal(await provider.getBlockNumber(), receipt.blockNumber)
			})
			await t.test('OR alternatives after a wildcard select the spender once', async () => {
				const topics = iface.encodeFilterTopics('Approval', [null, [wallet.address, recipient]])
				const logs = await provider.getLogs({ address, topics, fromBlock: receipt.blockNumber })
				assert.deepEqual(
					logs.map((log) => log.transactionHash),
					[approval.hash],
				)
			})
			await t.test('a trailing wildcard requires a real fourth topic', async () => {
				const topics = [iface.getEvent('Approval').topicHash, null, null, null]
				assert.deepEqual(await provider.getLogs({ address, topics, fromBlock: receipt.blockNumber }), [])
			})
			await t.test('the indexed event cannot be found at a different emitting address', async () => {
				const topics = [iface.getEvent('Approval').topicHash]
				assert.deepEqual(await provider.getLogs({ address: recipient, topics, fromBlock: receipt.blockNumber }), [])
			})
			// Clearing a nonzero slot earns a refund. Supply the gas budget before that refund.
			const revoke = await token.approve(recipient, 0n, { gasLimit: 100_000n })
			const revoked = await revoke.wait()
			await t.test('revocation is visible through the same read method without waiting for a cache', async () => {
				assert.equal(await token.allowance(wallet.address, recipient), 0n)
				assert.equal(revoked.status, 1)
				assert.equal(revoke.nonce, approval.nonce + 1)
			})
			await t.test('multi-block filters retain both amounts in chain order', async () => {
				const events = await token.queryFilter(
					token.filters.Approval(null, recipient),
					receipt.blockNumber,
					revoked.blockNumber,
				)
				assert.deepEqual(
					events.map((log) => [log.transactionHash, log.args.value]),
					[
						[approval.hash, 42n],
						[revoke.hash, 0n],
					],
				)
			})
			await t.test('a development account signs transactions and messages', async () => {
				const signer = await provider.getSigner(1)
				const transfer = await (await signer.sendTransaction({ to: recipient, value: 1n })).wait()
				assert.equal(transfer.from, signer.address)
				assert.equal(await provider.getBalance(recipient), 1n)
				assert.equal(verifyMessage('hello', await signer.signMessage('hello')), signer.address)
			})
		} finally {
			provider.destroy()
		}
	})
}

test('CommonJS and ESM consumers share live state only when given the same transport', async (t) => {
	const cjs = require('@tevm/ethers')
	const writer = await esm.TevmProvider.createMemoryProvider()
	t.after(() => writer.destroy())
	const reader = new cjs.TevmProvider({ tevm: writer.tevm })
	t.after(() => reader.destroy())
	const isolated = await cjs.TevmProvider.createMemoryProvider()
	t.after(() => isolated.destroy())
	const balance = (1n << 100n) + 7n
	const deployedBytecode = '0x602a60005260206000f3'
	await writer.tevm.setAccount({ address: recipient, nonce: 9n, balance, deployedBytecode })
	await t.test('a large action balance survives the JSON-RPC quantity boundary', async () => {
		assert.equal(await reader.getBalance(recipient), balance)
		assert.equal(
			await reader.request({ method: 'eth_getBalance', params: [recipient, 'latest'] }),
			`0x${balance.toString(16)}`,
		)
	})
	await t.test('an action nonce becomes an ethers transaction count', async () => {
		assert.equal(await reader.getTransactionCount(recipient), 9)
	})
	await t.test('a fresh memory provider sees neither balance nor installed runtime', async () => {
		assert.equal(await isolated.getBalance(recipient), 0n)
		assert.equal(await isolated.getCode(recipient), '0x')
	})
	await t.test('an ESM contract executes installed code through the CommonJS provider', async () => {
		const contract = new esm.Contract(recipient, ['function answer() view returns (uint256)'], reader)
		assert.equal(await contract.answer(), 42n)
	})
	await t.test('RPC writes on the wrapper are visible through the original action API', async () => {
		await reader.send('tevm_setAccount', [{ address: recipient, balance: '0x2b' }])
		assert.equal((await writer.tevm.getAccount({ address: recipient })).balance, 43n)
		assert.equal(await reader.getBalance(recipient), 43n)
	})
	await t.test('destroying the wrapper leaves the original provider operational', async () => {
		reader.destroy()
		assert.equal(await writer.getBalance(recipient), 43n)
	})
})
