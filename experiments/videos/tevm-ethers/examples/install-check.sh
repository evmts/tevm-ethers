#!/usr/bin/env bash
# State video evidence: does the README install command give a package that imports?
#   install-check.sh <empty scratch directory>     (needs Node 26, pnpm 12 and the npm registry)
set -euo pipefail
work=$(mkdir -p "$1" && cd "$1" && pwd)
packages=(@tevm/ethers ethers tevm@1.0.0-next.149 viem@2.46.0)

for project in fresh pinned; do
	mkdir -p "$work/$project"
	cd "$work/$project"
	echo '{"name":"install-check","private":true,"type":"module"}' > package.json
	cat > hello.mjs <<'JS'
import { TevmProvider } from '@tevm/ethers'
const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
console.log({ chainId: await provider.send('eth_chainId', []), blockNumber: await provider.getBlockNumber() })
provider.destroy()
JS
	if [ "$project" = pinned ]; then
		# The versions the tevm-ethers lockfile resolves at 29199019.
		{
			echo 'overrides:'
			for name in binarytree block blockchain common evm mpt rlp statemanager tx util vm; do
				echo "  \"@ethereumjs/$name\": 10.1.2"
			done
		} > pnpm-workspace.yaml
	fi
	pnpm add --ignore-scripts "${packages[@]}" > install.log 2>&1
	echo "== $project"
	ls node_modules/.pnpm | grep '^@ethereumjs+evm' | cut -d_ -f1
	node hello.mjs 2>&1 | grep -E '^SyntaxError|chainId' || true
done
