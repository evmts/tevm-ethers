// State video evidence: which behaviours described in the README exist in an installed release?
//   node probe-release.mjs <directory whose node_modules (or own package) provides @tevm/ethers>
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const require = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))
const { TevmProvider } = require('@tevm/ethers')
const timeout = (promise, ms = 5000) =>
	Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref())])
const attempt = async (run) => {
	try {
		return { ok: true, value: String(await timeout(run())) }
	} catch (error) {
		return { ok: false, name: error.name, code: error.code ?? null, message: String(error.message).slice(0, 90) }
	}
}

const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
const report = {
	version: require('@tevm/ethers/package.json').version,
	// Not ethers.version: the 6.18.0 CommonJS build still reports 6.17.0 there.
	ethers: JSON.parse(readFileSync(resolve(dirname(require.resolve('ethers')), '../package.json'), 'utf8')).version,
	send_chainId: await attempt(() => provider.send('eth_chainId', [])),
	getBlockNumber: await attempt(() => provider.getBlockNumber()),
	readme_request: await attempt(async () => provider.request({ method: 'eth_chainId' })),
	primitive_client: await attempt(async () => new TevmProvider(1)),
	invalid_params: await attempt(() => provider.send('eth_getBalance', [])),
}
console.log(JSON.stringify(report, null, 1))
provider.destroy()
process.exit(0)
