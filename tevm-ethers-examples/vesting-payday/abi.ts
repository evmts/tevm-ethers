/**
 * The vault ABI as a const, which is what lets `Contract` from @tevm/ethers infer argument, return
 * and event types. compile.ts refuses to run if it no longer matches VestingVault.sol.
 */
export const vaultAbi = [
	{
		type: 'constructor',
		stateMutability: 'nonpayable',
		inputs: [
			{ name: 'token_', type: 'address' },
			{
				name: 'grants_',
				type: 'tuple[]',
				components: [
					{ name: 'id', type: 'bytes32' },
					{ name: 'payee', type: 'address' },
					{ name: 'total', type: 'uint256' },
					{ name: 'cliffDays', type: 'uint256' },
					{ name: 'durationDays', type: 'uint256' },
				],
			},
		],
	},
	{ type: 'error', name: 'NothingDue', inputs: [{ name: 'id', type: 'bytes32' }] },
	{
		type: 'error',
		name: 'VaultShortfall',
		inputs: [
			{ name: 'id', type: 'bytes32' },
			{ name: 'needed', type: 'uint256' },
			{ name: 'available', type: 'uint256' },
		],
	},
	{ type: 'error', name: 'TransferFailed', inputs: [{ name: 'id', type: 'bytes32' }] },
	{
		type: 'event',
		name: 'Released',
		inputs: [
			{ name: 'id', type: 'bytes32', indexed: true },
			{ name: 'payee', type: 'address', indexed: true },
			{ name: 'amount', type: 'uint256', indexed: false },
		],
	},
	{
		type: 'function',
		name: 'release',
		stateMutability: 'nonpayable',
		inputs: [{ name: 'id', type: 'bytes32' }],
		outputs: [{ name: 'amount', type: 'uint256' }],
	},
	{
		type: 'function',
		name: 'releasable',
		stateMutability: 'view',
		inputs: [{ name: 'id', type: 'bytes32' }],
		outputs: [{ name: '', type: 'uint256' }],
	},
	{
		type: 'function',
		name: 'released',
		stateMutability: 'view',
		inputs: [{ name: 'id', type: 'bytes32' }],
		outputs: [{ name: '', type: 'uint256' }],
	},
	{
		type: 'function',
		name: 'start',
		stateMutability: 'view',
		inputs: [],
		outputs: [{ name: '', type: 'uint256' }],
	},
	{
		type: 'function',
		name: 'token',
		stateMutability: 'view',
		inputs: [],
		outputs: [{ name: '', type: 'address' }],
	},
	{
		type: 'function',
		name: 'vestedAt',
		stateMutability: 'view',
		inputs: [
			{ name: 'id', type: 'bytes32' },
			{ name: 'timestamp', type: 'uint256' },
		],
		outputs: [{ name: '', type: 'uint256' }],
	},
] as const
