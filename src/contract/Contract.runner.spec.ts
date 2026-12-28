import { type ContractRunner, type ContractTransactionResponse, Result, type TransactionRequest } from 'ethers'
import { parseAbi } from 'viem'
import { expect, expectTypeOf, it } from 'vitest'
import { Contract, Interface } from '../index.js'

const address = '0x0000000000000000000000000000000000001234'
const other = '0x0000000000000000000000000000000000005678'
const abi = parseAbi([
	'function balance(address owner) view returns (uint256 amount)',
	'function quote(uint256 amount) pure returns (uint256 net, bool valid)',
	'function reserve(uint256 amount) payable returns (bool accepted)',
	'function clear()',
	'function details() view returns ((int256 delta, string memo) detail)',
	'function admins() view returns (address[])',
	'function matrix() view returns (uint256[2][])',
	'function batch((address owner,uint256 amount)[] rows)',
	'event Reserved(address indexed owner, uint256 amount)',
	'error Limit(uint256 remaining)',
])
const iface = new Interface(abi)
function connect(runner: Partial<ContractRunner> = {}) {
	return new Contract(address, iface, { provider: null, ...runner })
}

it('dispatches a typed view to call with the selected owner and historic block', async () => {
	const contract = connect({
		async call(tx) {
			expect(tx).toMatchObject({ to: address, blockTag: 12, data: iface.encodeFunctionData('balance', [other]) })
			return iface.encodeFunctionResult('balance', [99n])
		},
	})
	const result = await contract.balance(other, { blockTag: 12 })
	expectTypeOf(result).toEqualTypeOf<bigint>()
	expect(result).toBe(99n)
})

it('keeps the named Result wrapper for staticCallResult even with a single output', async () => {
	const contract = connect({ call: async () => iface.encodeFunctionResult('balance', [0n]) })
	const result = await contract.balance.staticCallResult(other)
	expectTypeOf(result).toEqualTypeOf<Result>()
	expect(result).toBeInstanceOf(Result)
	expect(result.getValue('amount')).toBe(0n)
})

it('decodes multiple pure outputs as a typed Result with named fields', async () => {
	const contract = connect({ call: async () => iface.encodeFunctionResult('quote', [3n, false]) })
	const result = await contract.quote(4n)
	expectTypeOf(result).toEqualTypeOf<Result & readonly [bigint, boolean]>()
	expect(result.toObject()).toEqual({ net: 3n, valid: false })
})

it('unwraps a single tuple without losing its ethers Result methods', async () => {
	const contract = connect({ call: async () => iface.encodeFunctionResult('details', [[-5n, 'late']]) })
	const result = await contract.details()
	expectTypeOf(result).toEqualTypeOf<Result & readonly [bigint, string]>()
	expect(result.toArray()).toEqual([-5n, 'late'])
	expect(result.getValue('memo')).toBe('late')
})

it('unwraps a dynamic address list to the inferred array element type', async () => {
	const contract = connect({ call: async () => iface.encodeFunctionResult('admins', [[address, other]]) })
	const result = await contract.admins()
	expectTypeOf(result).toEqualTypeOf<readonly string[]>()
	expect([...result]).toEqual([address, other])
})

it('freezes every dimension of a decoded array', async () => {
	const contract = connect({ call: async () => iface.encodeFunctionResult('matrix', [[[1n, 2n]]]) })
	const result = await contract.matrix()
	expectTypeOf(result).toEqualTypeOf<readonly (readonly bigint[])[]>()
	expect(result).toEqual([[1n, 2n]])
	expect(() => Array.prototype.push.call(result, [3n, 4n])).toThrow(TypeError)
	expect(() => Array.prototype.push.call(result[0], 3n)).toThrow(TypeError)
})

it('uses a call for a payable simulation while preserving its transaction value', async () => {
	const contract = connect({
		async call(tx) {
			expect(tx.value).toBe(7n)
			return iface.encodeFunctionResult('reserve', [false])
		},
	})
	expectTypeOf<Awaited<ReturnType<typeof contract.reserve>>>().toEqualTypeOf<ContractTransactionResponse>()
	const accepted = await contract.reserve.staticCall(9n, { value: 7n })
	expectTypeOf(accepted).toEqualTypeOf<boolean>()
	expect(accepted).toBe(false)
})

it('an empty successful write simulation decodes to an empty Result', async () => {
	const result = await connect({ call: async () => '0x' }).clear.staticCall()
	expectTypeOf(result).toEqualTypeOf<Result & readonly []>()
	expect(result.toArray()).toEqual([])
})

it('retains nested tuple input names and order during transaction population', async () => {
	const rows: { owner: `0x${string}`; amount: bigint }[] = [
		{ owner: other, amount: 8n },
		{ owner: address, amount: 2n },
	]
	const tx = await connect().batch.populateTransaction(rows)
	expect(tx.data).toBe(
		iface.encodeFunctionData('batch', [
			[
				[other, 8n],
				[address, 2n],
			],
		]),
	)
})

it('delegates estimation without executing the write or losing overrides', async () => {
	const contract = connect({
		async estimateGas(tx) {
			expect(tx).toMatchObject({ to: address, from: other, value: 7n, data: iface.encodeFunctionData('reserve', [9n]) })
			return 42000n
		},
	})
	const estimate = await contract.reserve.estimateGas(9n, { from: other, value: 7n })
	expectTypeOf(estimate).toEqualTypeOf<bigint>()
	expect(estimate).toBe(42000n)
})

it('ordinary payable invocation requires a sender even if a call runner exists', async () => {
	const contract = connect({ call: async () => iface.encodeFunctionResult('reserve', [true]) })
	await expect(contract.reserve(1n)).rejects.toMatchObject({
		code: 'UNSUPPORTED_OPERATION',
		operation: 'sendTransaction',
	})
})

it('explicit send on a view method uses the transaction runner', async () => {
	const stopped = new Error('submission stopped')
	let seen: TransactionRequest | undefined
	const contract = connect({
		async sendTransaction(tx) {
			seen = tx
			throw stopped
		},
	})
	await expect(contract.balance.send(other)).rejects.toBe(stopped)
	expect(seen).toMatchObject({ to: address, data: iface.encodeFunctionData('balance', [other]) })
})

it('rejects destination overrides instead of redirecting the generated transaction', async () => {
	await expect(connect().getFunction('clear').populateTransaction({ to: other })).rejects.toMatchObject({
		code: 'INVALID_ARGUMENT',
		argument: 'overrides.to',
	})
})

it('rejects calldata overrides instead of replacing the ABI selector', async () => {
	await expect(connect().getFunction('clear').populateTransaction({ data: '0x00' })).rejects.toMatchObject({
		code: 'INVALID_ARGUMENT',
		argument: 'overrides.data',
	})
})

it('leaves reusable frozen overrides unchanged during transaction normalization', async () => {
	const overrides = Object.freeze({ gasLimit: 40000n, from: other, nonce: 12 })
	const tx = await connect().clear.populateTransaction(overrides)
	expect(tx).toMatchObject({ ...overrides, to: address, data: iface.encodeFunctionData('clear') })
	expect(overrides).toEqual({ gasLimit: 40000n, from: other, nonce: 12 })
})

it('reattaching the method to another target leaves its original contract unchanged', async () => {
	const original = connect()
	const attached = original.attach(other)
	expect((await attached.getFunction('clear').populateTransaction()).to).toBe(other)
	expect((await original.clear.populateTransaction()).to).toBe(address)
})

it('reconnecting changes the call runner without replacing the interface', async () => {
	const first = connect({ call: async () => iface.encodeFunctionResult('balance', [1n]) })
	const second = first.connect({ provider: null, call: async () => iface.encodeFunctionResult('balance', [2n]) })
	expect(second.interface).toBe(first.interface)
	expect(await second.getFunction('balance')(other)).toBe(2n)
	expect(await first.balance(other)).toBe(1n)
})

it('resolves an addressable contract target once across populated methods', async () => {
	let calls = 0
	const contract = new Contract(
		{
			async getAddress() {
				calls++
				return address
			},
		},
		abi,
	)
	const [one, two] = await Promise.all([
		contract.clear.populateTransaction(),
		contract.balance.populateTransaction(other),
	])
	expect([one.to, two.to]).toEqual([address, address])
	expect(calls).toBe(1)
})

it('recursively resolves names used inside tuple arrays before encoding', async () => {
	const contract = connect({
		async resolveName(name) {
			expect(name).toBe('owner.eth')
			return other
		},
	})
	const tx = await contract.getFunction('batch').populateTransaction([['owner.eth', 3n]])
	expect(tx.data).toBe(iface.encodeFunctionData('batch', [[[other, 3n]]]))
})

it('retains an unrelated runner error by identity', async () => {
	const failure = new Error('offline')
	const contract = connect({
		call: async () => {
			throw failure
		},
	})
	await expect(contract.balance(other)).rejects.toBe(failure)
})

it('decodes a runner call exception with the contract custom error and invocation', async () => {
	const data = iface.encodeErrorResult('Limit', [2n])
	const contract = connect({
		call: async () => {
			throw Object.assign(new Error('reverted'), { code: 'CALL_EXCEPTION', data })
		},
	})
	await expect(contract.reserve.staticCall(9n)).rejects.toMatchObject({
		code: 'CALL_EXCEPTION',
		data,
		revert: { name: 'Limit', signature: 'Limit(uint256)' },
		invocation: { method: 'reserve', signature: 'reserve(uint256)' },
	})
})

it('attaches the method signature to malformed return data errors', async () => {
	const contract = connect({ call: async () => '0x1234' })
	await expect(contract.balance(other)).rejects.toMatchObject({
		code: 'BAD_DATA',
		value: '0x1234',
		info: { method: 'balance', signature: 'balance(address)' },
	})
})
