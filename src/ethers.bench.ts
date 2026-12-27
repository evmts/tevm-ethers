import { afterAll, beforeAll, bench, describe } from 'vitest'
import { Contract, Interface, TevmProvider } from './index.js'

const options = { time: 250, warmupTime: 60, warmupIterations: 5, throws: true }
const address = '0x0000000000000000000000000000000000006001'
const answer = `0x${'0'.repeat(62)}2a`
const iface = new Interface(['function answer() view returns (uint256)'])
let provider: TevmProvider
let contract: InstanceType<typeof Contract>

beforeAll(async () => {
	provider = await TevmProvider.createMemoryProvider()
	await provider.tevm.setAccount({ address, balance: 42n, deployedBytecode: '0x602a60005260206000f3' })
	contract = new Contract(address, iface, provider)
})

afterAll(() => provider?.destroy())

describe('TevmProvider', () => {
	bench(
		'getBlockNumber',
		async () => {
			if ((await provider.getBlockNumber()) !== 0) throw new Error('Expected the genesis block')
		},
		options,
	)
	bench(
		'getBalance',
		async () => {
			if ((await provider.getBalance(address)) !== 42n) throw new Error('Unexpected balance')
		},
		options,
	)
	bench(
		'call',
		async () => {
			if ((await provider.call({ to: address })) !== answer) throw new Error('Unexpected EVM result')
		},
		options,
	)
	bench(
		'send eth_chainId',
		async () => {
			if ((await provider.send('eth_chainId', [])) !== '0x384') throw new Error('Unexpected chain ID')
		},
		options,
	)
})

describe('ethers adapters', () => {
	bench(
		'Interface decodeFunctionResult',
		() => {
			if (iface.decodeFunctionResult('answer', answer)[0] !== 42n) throw new Error('Unexpected ABI result')
		},
		options,
	)
	bench(
		'Contract read',
		async () => {
			if ((await contract.getFunction('answer')()) !== 42n) throw new Error('Unexpected contract result')
		},
		options,
	)
})

describe('provider transport and state', () => {
	bench(
		'wrap an existing node and resolve its network',
		async () => {
			const reader = new TevmProvider({ tevm: provider.tevm })
			try {
				if ((await reader.getNetwork()).chainId !== 900n) throw new Error('Unexpected chain')
			} finally {
				reader.destroy()
			}
		},
		options,
	)
	bench(
		'read runtime bytecode',
		async () => {
			if ((await provider.getCode(address)) !== '0x602a60005260206000f3') throw new Error('Unexpected code')
		},
		options,
	)
	bench(
		'read transaction count',
		async () => {
			if ((await provider.getTransactionCount(address)) !== 0) throw new Error('Unexpected nonce')
		},
		options,
	)
	bench(
		'read an uninitialized storage slot',
		async () => {
			if (BigInt(await provider.getStorage(address, 0)) !== 0n) throw new Error('Unexpected storage')
		},
		options,
	)
	bench(
		'estimate a contract call',
		async () => {
			if ((await provider.estimateGas({ to: address })) < 21000n) throw new Error('Invalid gas estimate')
		},
		options,
	)
	bench(
		'request an EIP-1193 balance',
		async () => {
			const value = await provider.request({ method: 'eth_getBalance', params: [address, 'latest'] })
			if (value !== '0x2a') throw new Error('Unexpected balance quantity')
		},
		options,
	)
	bench(
		'read a Tevm account through the action API',
		async () => {
			if ((await provider.tevm.getAccount({ address })).balance !== 42n) throw new Error('Unexpected action balance')
		},
		options,
	)
	bench(
		'mixed JSON-RPC batch with one method failure',
		async () => {
			const results = await provider._send([
				{ id: 1, method: 'eth_chainId', params: [], jsonrpc: '2.0' },
				{ id: 2, method: 'missing', params: [], jsonrpc: '2.0' },
			])
			if (!results.some((r) => r.id === 1 && 'result' in r && r.result === '0x384')) throw new Error('Missing chain')
			if (!results.some((r) => r.id === 2 && 'error' in r && r.error.code === -32601)) throw new Error('Missing error')
		},
		options,
	)
	bench(
		'concurrent balance, nonce and code reads',
		async () => {
			const [balance, nonce, code] = await Promise.all([
				provider.getBalance(address),
				provider.getTransactionCount(address),
				provider.getCode(address),
			])
			if (balance !== 42n || nonce !== 0 || code !== '0x602a60005260206000f3') throw new Error('Inconsistent reads')
		},
		options,
	)
})

describe('contract consumer paths', () => {
	const events = new Interface(['event Update(address indexed owner, uint256 value)', 'error Invalid(uint256 value)'])
	const log = events.encodeEventLog('Update', [address, 42n])
	const failed = events.encodeErrorResult('Invalid', [42n])
	const data = iface.encodeFunctionData('answer', [])
	bench(
		'populate a contract transaction without execution',
		async () => {
			const tx = await contract.getFunction('answer').populateTransaction()
			if (tx.to !== address || tx.data !== data) throw new Error('Unexpected transaction')
		},
		options,
	)
	bench(
		'parse transaction input by selector',
		() => {
			if (iface.parseTransaction({ data })?.name !== 'answer') throw new Error('Missing function')
		},
		options,
	)
	bench(
		'parse a log with indexed and non-indexed arguments',
		() => {
			const parsed = events.parseLog(log)
			if (parsed?.args[0] !== address || parsed.args[1] !== 42n) throw new Error('Unexpected event')
		},
		options,
	)
	bench(
		'decode a custom error',
		() => {
			if (events.parseError(failed)?.args[0] !== 42n) throw new Error('Unexpected error data')
		},
		options,
	)
})
