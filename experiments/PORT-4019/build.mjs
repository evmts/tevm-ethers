// Compiles the Solidity fixture and copies the wasm engine into build/ (both are generated, not committed).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const [wasm] = process.argv.slice(2)
if (!wasm) throw new Error('usage: node build.mjs <path to port4019_sweep.wasm>')
const solc = createRequire(import.meta.url)('solc')
const here = (path) => new URL(path, import.meta.url)
const output = JSON.parse(
	solc.compile(
		JSON.stringify({
			language: 'Solidity',
			sources: { 'BandPool.sol': { content: readFileSync(here('contracts/BandPool.sol'), 'utf8') } },
			settings: {
				evmVersion: 'cancun',
				viaIR: true,
				optimizer: { enabled: true, runs: 200 },
				outputSelection: { '*': { '*': ['abi', 'evm.deployedBytecode.object', 'storageLayout'] } },
			},
		}),
	),
)
const errors = (output.errors ?? []).filter((error) => error.severity === 'error')
if (errors.length) throw new Error(errors.map((error) => error.formattedMessage).join('\n'))
const { abi, evm, storageLayout } = output.contracts['BandPool.sol'].BandPool
mkdirSync(here('build/'), { recursive: true })
writeFileSync(
	here('build/BandPool.json'),
	JSON.stringify({ abi, runtime: `0x${evm.deployedBytecode.object}`, storage: storageLayout.storage }),
)
copyFileSync(wasm, here('build/sweep.wasm'))
