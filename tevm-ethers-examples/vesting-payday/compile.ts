import { readFileSync } from 'node:fs'
import { Interface, type InterfaceAbi } from 'ethers'
import solc from 'solc'
import { vaultAbi } from './abi.ts'

const file = 'VestingVault.sol'

const signatures = (abi: InterfaceAbi) => new Interface(abi).format().sort().join('\n')

/** Compiles VestingVault.sol and returns its creation bytecode. */
export function compileVault(): string {
	const input = {
		language: 'Solidity',
		sources: { [file]: { content: readFileSync(new URL(file, import.meta.url), 'utf8') } },
		settings: {
			evmVersion: 'paris',
			optimizer: { enabled: true, runs: 200 },
			outputSelection: { [file]: { VestingVault: ['abi', 'evm.bytecode.object'] } },
		},
	}
	const output = JSON.parse(solc.compile(JSON.stringify(input)))
	if (output.errors?.length) {
		throw new Error(output.errors.map((error: { formattedMessage: string }) => error.formattedMessage).join('\n'))
	}
	const { abi, evm } = output.contracts[file].VestingVault
	if (signatures(abi) !== signatures(vaultAbi)) {
		throw new Error(`abi.ts does not match ${file}. Update abi.ts to:\n${signatures(abi)}`)
	}
	return `0x${evm.bytecode.object}`
}
