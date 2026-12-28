import type {
	Abi,
	AbiParametersToPrimitiveTypes,
	ExtractAbiEventNames,
	ExtractAbiFunction,
	ExtractAbiFunctionNames,
} from '@tevm/utils'
import type {
	BaseContract,
	BlockTag,
	ContractTransactionResponse,
	EventLog,
	Indexed,
	Log,
	Result,
	UndecodedEventLog,
} from 'ethers'
import type { BaseContractMethod } from './BaseContractMethod.js'

type EthersAbiParameter = {
	readonly type: string
	readonly components?: readonly EthersAbiParameter[]
}

type EthersAbiParameterToPrimitiveType<TParameter> = TParameter extends {
	readonly type: `${infer TType}[${string}]${infer TRest}`
}
	? TParameter extends { readonly components: infer TComponents extends readonly EthersAbiParameter[] }
		? ReadonlyArray<
				EthersAbiParameterToPrimitiveType<{ readonly type: `${TType}${TRest}`; readonly components: TComponents }>
			>
		: ReadonlyArray<EthersAbiParameterToPrimitiveType<{ readonly type: `${TType}${TRest}` }>>
	: TParameter extends { readonly type: `uint${string}` | `int${string}` | 'uint' | 'int' }
		? bigint
		: TParameter extends { readonly type: 'bool' }
			? boolean
			: TParameter extends { readonly type: 'address' | 'string' | `bytes${string}` | 'bytes' | 'function' }
				? string
				: TParameter extends {
							readonly type: 'tuple'
							readonly components: infer TComponents extends readonly EthersAbiParameter[]
						}
					? Result & EthersAbiParametersToPrimitiveTypes<TComponents>
					: unknown

type EthersAbiParametersToPrimitiveTypes<TParameters extends readonly EthersAbiParameter[]> = {
	[TKey in keyof TParameters]: EthersAbiParameterToPrimitiveType<TParameters[TKey]>
}

type EthersFunctionOutput<TAbi extends Abi, TFunctionName extends ExtractAbiFunctionNames<TAbi>> =
	EthersAbiParametersToPrimitiveTypes<ExtractAbiFunction<TAbi, TFunctionName>['outputs']> extends infer TOutputs extends
		readonly unknown[]
		? TOutputs['length'] extends 1
			? TOutputs[0]
			: Result & TOutputs
		: never

// Indexed dynamic values and aggregates have no decoded value in the log.
type EthersEventValue<TInput> = TInput extends {
	readonly indexed: true
	readonly type: 'string' | 'bytes' | 'tuple' | `${string}[${string}]`
}
	? Indexed
	: EthersAbiParameterToPrimitiveType<TInput>

type EventFieldName<TInput> = TInput extends { readonly name: infer TName extends string }
	? Exclude<TName, '' | keyof unknown[] | 'getValue' | 'toArray' | 'toObject'>
	: never

type EthersEventLog<TEvent> = TEvent extends { readonly inputs: infer TInputs extends readonly EthersAbiParameter[] }
	? EventLog & {
			readonly args: {
				readonly [K in keyof TInputs]: EthersEventValue<TInputs[K]>
			} & {
				readonly [Name in EventFieldName<TInputs[number]>]: EthersEventValue<
					Extract<TInputs[number], { readonly name: Name }>
				>
			}
		}
	: never

/**
 * An ethers `BaseContract` with methods and events derived from a const ABI.
 *
 * - `pure`/`view` functions resolve to their decoded return value (a single output is unwrapped;
 *   multiple outputs become an ethers `Result` intersected with the output tuple).
 * - `nonpayable`/`payable` functions resolve to a `ContractTransactionResponse`, and their
 *   `.staticCall()` resolves to the decoded return value.
 * - Decoded ABI arrays are readonly at every dimension.
 * - Named `queryFilter` results can include an `UndecodedEventLog` if decoding fails.
 *   Check for `args` before reading the typed event fields.
 *
 * @example
 * ```ts
 * import { Contract, TevmProvider, type TypesafeEthersContract } from '@tevm/ethers'
 *
 * const abi = [
 *   { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
 *   { type: 'event', name: 'Transfer', inputs: [{ indexed: true, name: 'from', type: 'address' }, { indexed: true, name: 'to', type: 'address' }, { indexed: false, name: 'value', type: 'uint256' }] },
 * ] as const
 *
 * const provider = await TevmProvider.createMemoryProvider({})
 * const token: TypesafeEthersContract<typeof abi> = new Contract('0x0000000000000000000000000000000000000001', abi, provider)
 *
 * const ok = await token.transfer.staticCall('0x0000000000000000000000000000000000000002', 1n)
 * console.log(ok) // boolean
 *
 * const logs = await token.queryFilter('Transfer', 0, 'latest')
 * for (const log of logs) {
 *   if ('args' in log) console.log(log.args.value) // bigint
 *   else console.error(log.error)
 * }
 * ```
 */
export type TypesafeEthersContract<TAbi extends Abi> = {
	// Match known names before the broad BaseContract overload.
	queryFilter<TName extends ExtractAbiEventNames<TAbi>>(
		event: TName,
		fromBlock?: BlockTag,
		toBlock?: BlockTag,
	): Promise<
		Array<
			string extends TName
				? EventLog | Log
				: UndecodedEventLog | EthersEventLog<Extract<TAbi[number], { readonly type: 'event'; readonly name: TName }>>
		>
	>
} & BaseContract & {
		// readonly methods
		[TFunctionName in ExtractAbiFunctionNames<TAbi, 'pure' | 'view'>]: BaseContractMethod<
			AbiParametersToPrimitiveTypes<ExtractAbiFunction<TAbi, TFunctionName>['inputs']>,
			EthersFunctionOutput<TAbi, TFunctionName>,
			EthersFunctionOutput<TAbi, TFunctionName>
		>
	} & {
		// write methods
		[TFunctionName in ExtractAbiFunctionNames<TAbi, 'nonpayable' | 'payable'>]: BaseContractMethod<
			AbiParametersToPrimitiveTypes<ExtractAbiFunction<TAbi, TFunctionName>['inputs']>,
			EthersFunctionOutput<TAbi, TFunctionName>,
			ContractTransactionResponse
		>
	}
