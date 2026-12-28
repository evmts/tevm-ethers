import {
	type BaseContractMethod,
	Contract,
	type ContractMethodArgs,
	Interface,
	type TypesafeEthersContract,
} from '@tevm/ethers'
import type {
	BaseContract,
	ContractTransactionResponse,
	EventLog,
	Indexed,
	Log,
	Result,
	UndecodedEventLog,
} from 'ethers'

// Compile against the package exports after tsup, not the source declarations.
declare function equal<T extends true>(): void
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function accept<T>(value: T): void
const target = '0x0000000000000000000000000000000000000001'
const abi = [
	{
		type: 'function',
		name: 'transfer',
		stateMutability: 'nonpayable',
		inputs: [{ type: 'address' }, { type: 'uint256' }],
		outputs: [{ type: 'bool' }],
	},
	{
		type: 'function',
		name: 'balanceOf',
		stateMutability: 'view',
		inputs: [{ type: 'address' }],
		outputs: [{ type: 'uint256' }],
	},
	{ type: 'function', name: 'matrix', stateMutability: 'pure', inputs: [], outputs: [{ type: 'uint256[2][]' }] },
	{
		type: 'function',
		name: 'records',
		stateMutability: 'view',
		inputs: [],
		outputs: [{ type: 'tuple[][3][]', components: [{ type: 'int32' }, { type: 'bool' }] }],
	},
	{
		type: 'event',
		name: 'Changed',
		inputs: [
			{ type: 'address', name: 'owner', indexed: true },
			{ type: 'uint256', name: 'value', indexed: false },
			{ type: 'string', name: 'label', indexed: true },
			{ type: 'bool', name: '', indexed: false },
			{ type: 'uint256[][]', name: 'rows', indexed: false },
		],
	},
] as const

const iface = new Interface(abi)
const token = new Contract(target, iface)
accept<Interface>(iface)
accept<Contract>(token)
accept<TypesafeEthersContract<typeof abi>>(token)
accept<BaseContractMethod<[`0x${string}`, bigint], boolean>>(token.transfer)
accept<ContractMethodArgs<readonly [bigint]>>([1n, { gasLimit: 42n }])
accept<Interface>(Interface.from(abi))
accept<BaseContract>(Contract.from(target, abi))
const Generated = Contract.buildClass(abi)
accept<BaseContract>(new Generated(target))
accept<Contract>(new Contract(target, ['function name() view returns (string)']))
equal<Same<Awaited<ReturnType<typeof token.transfer>>, ContractTransactionResponse>>()
equal<Same<Awaited<ReturnType<typeof token.transfer.staticCall>>, boolean>>()
accept<Parameters<typeof token.transfer>>([target, 1n])
accept<Parameters<typeof token.balanceOf>>([target, { blockTag: 'latest' }])
token.transfer(target, 1n, { gasLimit: 50000n })
token.balanceOf(target, { blockTag: 'latest' })
equal<
	Same<[typeof target, string, { gasLimit: bigint }] extends Parameters<typeof token.transfer> ? true : false, false>
>()
equal<Same<[{ blockTag: string }] extends Parameters<typeof token.balanceOf> ? true : false, false>>()
equal<Same<['bad', bigint, {}] extends Parameters<typeof token.transfer.staticCall> ? true : false, false>>()
type Matrix = readonly (readonly bigint[])[]
type Records = ReadonlyArray<ReadonlyArray<ReadonlyArray<Result & readonly [bigint, boolean]>>>
const matrix = await token.matrix()
equal<Same<typeof matrix, Matrix>>()
equal<Same<Awaited<ReturnType<typeof token.matrix.staticCall>>, Matrix>>()
equal<Same<Awaited<ReturnType<typeof token.records>>, Records>>()
// @ts-expect-error ethers freezes the outer array
matrix.push([1n, 2n])
// @ts-expect-error fixed-size inner arrays are frozen too
matrix[0].push(1n)
const [log] = await token.queryFilter('Changed', 0, 'latest')
// @ts-expect-error a malformed event has no args
accept<Result>(log.args)
if ('args' in log) {
	accept<EventLog>(log)
	accept<Result>(log.args)
	equal<Same<typeof log.args.owner, string>>()
	equal<Same<typeof log.args.value, bigint>>()
	equal<Same<typeof log.args.label, Indexed>>()
	equal<Same<(typeof log.args)[1], bigint>>()
	equal<Same<(typeof log.args)[3], boolean>>()
	equal<Same<typeof log.args.rows, Matrix>>()
	equal<Same<(typeof log.args)[4], Matrix>>()
} else {
	equal<Same<typeof log, UndecodedEventLog>>()
	accept<Error>(log.error)
}
accept<(Log | EventLog)[]>(await token.queryFilter('*'))
