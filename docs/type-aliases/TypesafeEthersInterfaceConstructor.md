[**@tevm/ethers**](../README.md)

***

[@tevm/ethers](../globals.md) / TypesafeEthersInterfaceConstructor

# Type Alias: TypesafeEthersInterfaceConstructor

> **TypesafeEthersInterfaceConstructor** = `Pick`\<*typeof* `EthersInterface`, `"from"`\> & \{new \<`TAbi`\>(`abi`): `TypesafeEthersInterface`\<`TAbi`\>; new (`abi`): `Interface`; \}

Defined in: [src/contract/Contract.d.ts:28](https://github.com/evmts/tevm-ethers/blob/main/src/contract/Contract.d.ts#L28)

Constructor type for the typesafe [Interface](../variables/Interface.md). Carries the const ABI type through to a
[Contract](../variables/Contract.md) constructed with the interface.

## Example

```ts
import { Interface } from '@tevm/ethers'

const abi = [{ type: 'function', name: 'totalSupply', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const
const iface = new Interface(abi)
console.log(iface.getFunction('totalSupply')?.name) // 'totalSupply'
```
