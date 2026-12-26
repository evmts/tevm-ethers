import {
	type BaseContractMethod,
	Contract,
	type ContractMethodArgs,
	Interface,
	type TypesafeEthersContract,
} from '@tevm/ethers'

const abi = [
	{ type: 'function', name: 'values', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256[][]' }] },
] as const
const iface = new Interface(abi)
const contract = new Contract('0x0000000000000000000000000000000000000001', iface)
export const instance: Contract = contract
export const fromAbi: Interface = Interface.from(abi)
export const build = Contract.buildClass(abi)
export const matrix: Promise<bigint[][]> = contract.values()
export const typed: TypesafeEthersContract<typeof abi> = contract
export const read: BaseContractMethod<[], bigint[][], bigint[][]> = typed.values
export const args: ContractMethodArgs<[]> = [{ blockTag: 'latest' }]
