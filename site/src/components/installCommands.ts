const packages = '@tevm/ethers@1.0.0-next.148 ethers@6 tevm@1.0.0-next.149 viem@2.46.0'

export const MANAGERS = {
	npm: `npm install ${packages}`,
	pnpm: `pnpm add ${packages}`,
	yarn: `yarn add ${packages}`,
	bun: `bun add ${packages}`,
} as const

export const DEFAULT_MANAGER = 'pnpm' satisfies keyof typeof MANAGERS
