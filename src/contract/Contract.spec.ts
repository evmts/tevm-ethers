import { ERC20 } from '@tevm/contract'
import { type ContractTransactionResponse, ethers, FunctionFragment, Indexed, type Result } from 'ethers'
import { assertType, describe, expect, expectTypeOf, test } from 'vitest'
import { TevmProvider } from '../TevmProvider.js'
import { Contract, Interface } from './Contract.js'

const abi = [
	{ inputs: [], stateMutability: 'nonpayable', type: 'constructor' },
	{
		anonymous: false,
		inputs: [
			{
				indexed: true,
				internalType: 'address',
				name: 'owner',
				type: 'address',
			},
			{
				indexed: true,
				internalType: 'address',
				name: 'spender',
				type: 'address',
			},
			{
				indexed: false,
				internalType: 'uint256',
				name: 'value',
				type: 'uint256',
			},
		],
		name: 'Approval',
		type: 'event',
	},
	{
		anonymous: false,
		inputs: [{ indexed: true, internalType: 'address', name: 'usr', type: 'address' }],
		name: 'Deny',
		type: 'event',
	},
	{
		anonymous: false,
		inputs: [{ indexed: true, internalType: 'address', name: 'usr', type: 'address' }],
		name: 'Rely',
		type: 'event',
	},
	{
		anonymous: false,
		inputs: [
			{ indexed: true, internalType: 'address', name: 'from', type: 'address' },
			{ indexed: true, internalType: 'address', name: 'to', type: 'address' },
			{
				indexed: false,
				internalType: 'uint256',
				name: 'value',
				type: 'uint256',
			},
		],
		name: 'Transfer',
		type: 'event',
	},
	{
		inputs: [],
		name: 'DOMAIN_SEPARATOR',
		outputs: [{ internalType: 'bytes32', name: '', type: 'bytes32' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [],
		name: 'PERMIT_TYPEHASH',
		outputs: [{ internalType: 'bytes32', name: '', type: 'bytes32' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: '', type: 'address' },
			{ internalType: 'address', name: '', type: 'address' },
		],
		name: 'allowance',
		outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'spender', type: 'address' },
			{ internalType: 'uint256', name: 'value', type: 'uint256' },
		],
		name: 'approve',
		outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [{ internalType: 'address', name: '', type: 'address' }],
		name: 'balanceOf',
		outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'from', type: 'address' },
			{ internalType: 'uint256', name: 'value', type: 'uint256' },
		],
		name: 'burn',
		outputs: [],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [],
		name: 'decimals',
		outputs: [{ internalType: 'uint8', name: '', type: 'uint8' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'spender', type: 'address' },
			{ internalType: 'uint256', name: 'subtractedValue', type: 'uint256' },
		],
		name: 'decreaseAllowance',
		outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [{ internalType: 'address', name: 'usr', type: 'address' }],
		name: 'deny',
		outputs: [],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [],
		name: 'deploymentChainId',
		outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'spender', type: 'address' },
			{ internalType: 'uint256', name: 'addedValue', type: 'uint256' },
		],
		name: 'increaseAllowance',
		outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'to', type: 'address' },
			{ internalType: 'uint256', name: 'value', type: 'uint256' },
		],
		name: 'mint',
		outputs: [],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [],
		name: 'name',
		outputs: [{ internalType: 'string', name: '', type: 'string' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [{ internalType: 'address', name: '', type: 'address' }],
		name: 'nonces',
		outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'owner', type: 'address' },
			{ internalType: 'address', name: 'spender', type: 'address' },
			{ internalType: 'uint256', name: 'value', type: 'uint256' },
			{ internalType: 'uint256', name: 'deadline', type: 'uint256' },
			{ internalType: 'uint8', name: 'v', type: 'uint8' },
			{ internalType: 'bytes32', name: 'r', type: 'bytes32' },
			{ internalType: 'bytes32', name: 's', type: 'bytes32' },
		],
		name: 'permit',
		outputs: [],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [{ internalType: 'address', name: 'usr', type: 'address' }],
		name: 'rely',
		outputs: [],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [],
		name: 'symbol',
		outputs: [{ internalType: 'string', name: '', type: 'string' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [],
		name: 'totalSupply',
		outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'to', type: 'address' },
			{ internalType: 'uint256', name: 'value', type: 'uint256' },
		],
		name: 'transfer',
		outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [
			{ internalType: 'address', name: 'from', type: 'address' },
			{ internalType: 'address', name: 'to', type: 'address' },
			{ internalType: 'uint256', name: 'value', type: 'uint256' },
		],
		name: 'transferFrom',
		outputs: [{ internalType: 'bool', name: '', type: 'bool' }],
		stateMutability: 'nonpayable',
		type: 'function',
	},
	{
		inputs: [],
		name: 'version',
		outputs: [{ internalType: 'string', name: '', type: 'string' }],
		stateMutability: 'view',
		type: 'function',
	},
	{
		inputs: [{ internalType: 'address', name: '', type: 'address' }],
		name: 'wards',
		outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
] as const

const addresses = { 10: `0x${'da'.repeat(20)}` } as const

const createErc20Contract = async () => {
	const provider = await TevmProvider.createMemoryProvider({})
	const deployResult = await provider.tevm.deploy({ ...ERC20.deploy('Dai Stablecoin', 'DAI'), addToBlockchain: true })
	if (!deployResult.createdAddress) {
		throw new Error('contract never deployed')
	}
	return { contract: new Contract(deployResult.createdAddress, abi, provider), provider }
}

describe('ethers.Contract', () => {
	test('is the same constructor as ethers.Contract', () => {
		expect(Contract).toBe(ethers.Contract)
	})

	test('Should be typesafe with return types', () => {
		const c = new Contract(addresses[10], abi, null)

		assertType<ethers.Contract>(c)

		expectTypeOf<Awaited<ReturnType<typeof c.name>>>().toBeString()
		expectTypeOf<Awaited<ReturnType<typeof c.symbol>>>().toBeString()
		expectTypeOf<Awaited<ReturnType<typeof c.decimals>>>().toEqualTypeOf<bigint>()
		expectTypeOf<Awaited<ReturnType<typeof c.totalSupply>>>().toEqualTypeOf<bigint>()
		expectTypeOf<Awaited<ReturnType<typeof c.transfer>>>().toEqualTypeOf<ContractTransactionResponse>()
		expectTypeOf<Awaited<ReturnType<typeof c.transfer.staticCall>>>().toEqualTypeOf<boolean>()
		expectTypeOf<Awaited<ReturnType<typeof c.mint.staticCall>>>().toEqualTypeOf<Result & readonly []>()
	})

	test('infers a contract ABI from an interface without replacing ethers fragments', () => {
		const iface = new Interface(abi)
		assertType<ethers.Interface>(iface)
		const contract = new Contract(addresses[10], iface)
		expectTypeOf<Awaited<ReturnType<typeof contract.decimals>>>().toEqualTypeOf<bigint>()
		expect(iface.getFunction('decimals')).toBeInstanceOf(FunctionFragment)
		expect(iface.getFunction('decimals')?.format()).toBe('decimals()')
	})

	test('Should be typesafe with arguments', async () => {
		const c = new Contract(addresses[10], abi, null)

		assertType<Parameters<typeof c.totalSupply>>([])
		assertType<Parameters<typeof c.totalSupply>>([{ blockTag: 132873940, chainId: 25 }])
		assertType<Parameters<typeof c.balanceOf>>([addresses[10]])
		assertType<Parameters<typeof c.balanceOf>>([addresses[10], { blockTag: 132873940, chainId: 25 }])
		assertType<Parameters<typeof c.mint>>(['0x2342', 234234n])
		assertType<Parameters<typeof c.mint>>([
			'0x234234',
			234234n,
			{
				blockTag: 132873940,
				chainId: 25,
				gasLimit: BigInt(420),
				value: BigInt(420),
			},
		])

		// Types should throw
		// @ts-expect-error
		assertType<Parameters<typeof c.totalSupply>>(['0x234234'])
		// @ts-expect-error
		assertType<Parameters<typeof c.mint>>(['should be an address', BigInt(420)])
	})

	test('should work', async () => {
		const { contract, provider } = await createErc20Contract()
		try {
			expect(contract).toBeInstanceOf(Contract)
			expect(await contract.name()).toBe('Dai Stablecoin')
			expect(await contract.symbol()).toBe('DAI')
			expect(await contract.decimals()).toBe(18n)
			expect(await contract.totalSupply()).toBe(0n)
			expect(await contract.balanceOf('0x32307adfFE088e383AFAa721b06436aDaBA47DBE')).toBe(0n)
		} finally {
			provider.destroy()
		}
	})
})

describe('ABI results and class compatibility', () => {
	const target = '0x0000000000000000000000000000000000001234'
	const iface = new Interface([
		'function matrix() view returns (uint256[2][])',
		'function pairs() view returns (tuple(int32 delta,bool active)[][])',
		'event Changed(address indexed owner,uint256 value,string indexed label,bool)',
	])
	test('Interface rejects a malformed JSON ABI', () => {
		// Reflect.construct exercises runtime validation independently of the narrowed constructor types.
		expect(() => Reflect.construct(Interface, ['['])).toThrow(SyntaxError)
	})
	test('Interface.from preserves an existing instance', () => {
		expect(Interface.from(iface)).toBe(iface)
	})
	test('Contract.from retains the supplied ABI and target', async () => {
		const instance: Contract = Contract.from(target, iface)
		expect(instance.interface).toBe(iface)
		expect(await instance.getAddress()).toBe(target)
	})
	test('buildClass instances share the ABI but have separate targets', async () => {
		const Token = Contract.buildClass(iface)
		const a = new Token(target)
		const b = new Token(addresses[10])
		expect(a.interface.getFunction('matrix')?.format()).toBe('matrix()')
		expect(await b.getAddress()).not.toEqual(await a.getAddress())
	})
	test('keeps an empty outer dimension', () => {
		const data = iface.encodeFunctionResult('matrix', [[]])
		expect(iface.decodeFunctionResult('matrix', data).toArray(true)).toEqual([[]])
	})
	test('does not flatten fixed width rows', () => {
		const rows = [
			[1n, 2n],
			[3n, 4n],
		]
		const data = iface.encodeFunctionResult('matrix', [rows])
		expect(iface.decodeFunctionResult('matrix', data).toArray(true)).toEqual([rows])
	})
	test('rejects rows with a missing fixed-width element', () => {
		expect(() => iface.encodeFunctionResult('matrix', [[[1n]]])).toThrow()
	})
	test('retains named tuple fields inside ragged arrays', () => {
		const data = iface.encodeFunctionResult('pairs', [[[], [[-9n, true]]]])
		const [groups] = iface.decodeFunctionResult('pairs', data)
		expect(groups[0]).toHaveLength(0)
		expect(groups[1][0].delta).toBe(-9n)
		expect(groups[1][0].active).toBe(true)
	})
	const event = iface.getEvent('Changed')
	if (!event) throw new Error('missing Changed event')
	const encoded = iface.encodeEventLog(event, [target, 42n, 'memo', true])
	test('resolves both indexed addresses and non-indexed integers by name', () => {
		const args = iface.parseLog(encoded)?.args
		expect(args?.['owner']).toEqual(target)
		expect(args?.['value']).toBe(42n)
	})
	test('returns the topic placeholder for an indexed string', () => {
		const label = iface.parseLog(encoded)?.args['label']
		expect(Indexed.isIndexed(label)).toBe(true)
		expect(label.hash).toBe(encoded.topics[2])
	})
	test('includes unnamed fields by position without replacing Result methods', () => {
		const args = iface.parseLog(encoded)?.args
		expect(args?.[3]).toBe(true)
		expect(args?.toArray()).toHaveLength(4)
	})
})
