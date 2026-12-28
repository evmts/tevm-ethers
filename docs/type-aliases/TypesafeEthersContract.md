[**@tevm/ethers**](../README.md)

***

[@tevm/ethers](../globals.md) / TypesafeEthersContract

# Type Alias: TypesafeEthersContract\<TAbi\>

> **TypesafeEthersContract**\<`TAbi`\> = `object` & `BaseContract` & \{ \[TFunctionName in ExtractAbiFunctionNames\<TAbi, "pure" \| "view"\>\]: BaseContractMethod\<AbiParametersToPrimitiveTypes\<ExtractAbiFunction\<TAbi, TFunctionName\>\["inputs"\]\>, EthersFunctionOutput\<TAbi, TFunctionName\>, EthersFunctionOutput\<TAbi, TFunctionName\>\> \} & \{ \[TFunctionName in ExtractAbiFunctionNames\<TAbi, "nonpayable" \| "payable"\>\]: BaseContractMethod\<AbiParametersToPrimitiveTypes\<ExtractAbiFunction\<TAbi, TFunctionName\>\["inputs"\]\>, EthersFunctionOutput\<TAbi, TFunctionName\>, ContractTransactionResponse\> \}

Defined in: [src/contract/TypesafeEthersContract.ts:115](https://github.com/evmts/tevm-ethers/blob/main/src/contract/TypesafeEthersContract.ts#L115)

An ethers `BaseContract` with methods and events derived from a const ABI.

- `pure`/`view` functions resolve to their decoded return value (a single output is unwrapped;
  multiple outputs become an ethers `Result` intersected with the output tuple).
- `nonpayable`/`payable` functions resolve to a `ContractTransactionResponse`, and their
  `.staticCall()` resolves to the decoded return value.
- Decoded ABI arrays are readonly at every dimension.
- Named `queryFilter` results can include an `UndecodedEventLog` if decoding fails.
  Check for `args` before reading the typed event fields.

## Type Parameters

| Type Parameter |
| ------ |
| <a id="type-parameter-tabi"></a> `TAbi` *extends* `Abi` |

## Type Declaration

### queryFilter()

> **queryFilter**\<`TName`\>(`event`, `fromBlock?`, `toBlock?`): `Promise`\<(`string` *extends* `TName` ? `EventLog` \| `Log` : `UndecodedEventLog` \| `EthersEventLog`\<`Extract`\<`TAbi`\[`number`\], \{ `name`: `TName`; `type`: `"event"`; \}\>\>)[]\>

#### Type Parameters

| Type Parameter |
| ------ |
| `TName` *extends* `string` |

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `event` | `TName` |
| `fromBlock?` | `BlockTag` |
| `toBlock?` | `BlockTag` |

#### Returns

`Promise`\<(`string` *extends* `TName` ? `EventLog` \| `Log` : `UndecodedEventLog` \| `EthersEventLog`\<`Extract`\<`TAbi`\[`number`\], \{ `name`: `TName`; `type`: `"event"`; \}\>\>)[]\>

## Example

```ts
import { Contract, TevmProvider, type TypesafeEthersContract } from '@tevm/ethers'

const abi = [
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'event', name: 'Transfer', inputs: [{ indexed: true, name: 'from', type: 'address' }, { indexed: true, name: 'to', type: 'address' }, { indexed: false, name: 'value', type: 'uint256' }] },
] as const

const provider = await TevmProvider.createMemoryProvider({})
const token: TypesafeEthersContract<typeof abi> = new Contract('0x0000000000000000000000000000000000000001', abi, provider)

const ok = await token.transfer.staticCall('0x0000000000000000000000000000000000000002', 1n)
console.log(ok) // boolean

const logs = await token.queryFilter('Transfer', 0, 'latest')
for (const log of logs) {
  if ('args' in log) console.log(log.args.value) // bigint
  else console.error(log.error)
}
```
