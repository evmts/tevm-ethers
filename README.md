# @tevm/ethers

[![CI](https://github.com/evmts/tevm-ethers/actions/workflows/ci.yml/badge.svg)](https://github.com/evmts/tevm-ethers/actions/workflows/ci.yml)
[![Formal Verification](https://github.com/evmts/tevm-ethers/actions/workflows/verify.yml/badge.svg)](https://github.com/evmts/tevm-ethers/actions/workflows/verify.yml)
[![Continuous Fuzzing](https://github.com/evmts/tevm-ethers/actions/workflows/fuzz.yml/badge.svg)](https://github.com/evmts/tevm-ethers/actions/workflows/fuzz.yml)
[![npm](https://img.shields.io/npm/v/@tevm/ethers.svg)](https://www.npmjs.com/package/@tevm/ethers)

Ethers.js v6 integration for [Tevm](https://tevm.sh). This package provides:

- `TevmProvider`, an ethers `JsonRpcApiProvider` backed by an in-memory Tevm node or an existing Tevm client.
- Typed `Contract` and `Interface` exports that infer methods and events from a const ABI without code generation.

This repository was extracted from the Tevm monorepo so the integration can version and release on the cadence of ethers. Tevm's core packages remain independently published dependencies.

## Installation

```sh
pnpm add @tevm/ethers ethers tevm@1.0.0-next.149 viem@2.46.0
```

`ethers`, `tevm`, and `viem` are peer dependencies, so applications choose the versions they use. The current published Tevm packages require viem 2.46.0 or earlier because they reference chain definitions removed in later viem releases.

### npm compatibility with Tevm 1.0.0-next.149

If importing `@tevm/ethers` fails with a missing `EOFContainer` export, check
`npm ls @evmts/zevm @ethereumjs/evm`. The `@evmts/zevm@0.0.0` dependency imports
that symbol, which `@ethereumjs/evm@10.2.0` no longer exports. Add this override
to the application’s root `package.json` and run `npm install` again.

```json
{
  "overrides": {
    "@evmts/zevm@0.0.0": {
      "@ethereumjs/evm": "10.1.2"
    }
  }
}
```

The override applies only to that ZEVM version. Other consumers, including
`@ethereumjs/vm`, can still install their own compatible EVM versions.

## In-memory provider

```ts
import { TevmProvider } from '@tevm/ethers'

const provider = await TevmProvider.createMemoryProvider({
	miningConfig: { type: 'auto' },
})

try {
	const chainId = await provider.request({ method: 'eth_chainId' })
	const blockNumber = await provider.getBlockNumber()
	console.log({ chainId, blockNumber })
} finally {
	provider.destroy()
}
```

`TevmProvider` supports ethers provider APIs and exposes Tevm actions on `provider.tevm`. Its `request({ method, params })` method also works with ethers `BrowserProvider` in Node.js tests.

## Signers

The ten prefunded development accounts are available as ethers signers, as they are with Hardhat and Anvil:

```ts
import { TevmProvider } from '@tevm/ethers'
import { parseEther } from 'ethers'

const provider = await TevmProvider.createMemoryProvider({ miningConfig: { type: 'auto' } })
const [alice, bob] = await provider.listAccounts()

const transaction = await alice.sendTransaction({ to: bob.address, value: parseEther('1') })
await transaction.wait()
```

## Typed contracts

```ts
import { Contract } from '@tevm/ethers'

const abi = [
	{
		type: 'function',
		name: 'balanceOf',
		stateMutability: 'view',
		inputs: [{ name: 'account', type: 'address' }],
		outputs: [{ name: 'balance', type: 'uint256' }],
	},
] as const

const token = new Contract('0x0000000000000000000000000000000000001234', abi)
const request = await token.balanceOf.populateTransaction('0x0000000000000000000000000000000000000001')
console.log(request.data) // ABI-encoded balanceOf calldata
```

## Development

For development, use Node.js 26.15.1 from `.nvmrc` and pnpm 12.30.1 from `package.json`. The package supports Node.js `^24.24.0 || ^26.15.1`.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test               # unit, integration, and fuzz properties at default run counts
pnpm test:fuzz          # fuzz properties only; FUZZ_RUNS=10 runs ten times as many cases
pnpm test:e2e           # verify the ESM and CommonJS builds against an in-memory chain
pnpm bench              # vitest throughput benchmark
pnpm bench:stats        # statistical benchmark with the parity gate
pnpm audit:safety       # check SAFETY.md against source
pnpm verify:smt         # SMT-LIB2 proofs and source pins (needs z3)
pnpm verify:lean        # Lean 4 proofs and the oracle executable (needs elan)
pnpm test:differential  # Lean oracle against the real provider, ethers, and viem
```

The property tests use a fixed seed. On failure, fast-check prints the seed, shrink path, and minimized input; `FUZZ_SEED` replays it.

GitHub requires maintainer approval for checks on pull requests created by `GITHUB_TOKEN`, including the Changesets release PR. Approve the latest run from the PR checks before merging. The CI workflow also supports manual dispatch on the release branch if a pending run expires.

## Verification, testing, safety audit, and benchmarks

The table and benchmark results below record a historical run of the full gate suite in a 4-vCPU Linux container (Node v26.5.0, Lean 4.35.0, Z3 4.8.12) on 2026-12-06. The workflows in the last column run the checks against current source.

The current audit covers 24 scopes and 83 operations in 10 files. The property tests configure 3,100 default cases, including 300 log filter cases. Run `pnpm audit:safety` and `pnpm test:fuzz` to check this checkout.

| Gate | What it checks | Result | Workflow |
| --- | --- | --- | --- |
| Unit, integration, e2e | `pnpm test`, `pnpm test:e2e` | 37 tests in 5 files and 2 packaged-build tests pass | `ci.yml` |
| Lean 4 proofs | [`verify/lean/`](https://github.com/evmts/tevm-ethers/tree/main/verify/lean/): client resolution, request framing and response routing, the QUANTITY codec, `int256` words and padding | 68 theorems in 4 proof modules, each closed by `#audit_proof` (standard axioms only); 24 `#guard` conformance vectors; 0 `sorry`; 0 build warnings | `verify.yml` |
| SMT-LIB2 proofs | [`verify/smt/`](https://github.com/evmts/tevm-ethers/tree/main/verify/smt/): the same invariants, bit-precise or bounded, with Z3 | 17 theorems `unsat`, 15 vacuity checks `sat`, 2 witnesses `sat` (34 of 34 queries as expected) | `verify.yml` |
| Source pins | [`verify/smt/model_pins.json`](https://github.com/evmts/tevm-ethers/blob/main/verify/smt/model_pins.json) hashes every modeled function and dependency tarball | 13 pins match; the 30-check self-test mutates pins, sources, proof files, and theorems and every guard trips | `verify.yml`, `ci.yml` |
| Safety audit | [`SAFETY.md`](https://github.com/evmts/tevm-ethers/blob/main/SAFETY.md) against [`scripts/check-safety-audit.py`](https://github.com/evmts/tevm-ethers/blob/main/scripts/check-safety-audit.py) | 23 scopes and 73 operations in 10 files, 0 drift; 15 linter regression tests pass | `verify.yml`, `ci.yml` |
| Fuzzing | fast-check properties in `src/**/*.fuzz.spec.ts` | 2,800 cases per `pnpm test`; 28,000 cases at `FUZZ_RUNS=10`; 0 failures | `fuzz.yml` |
| Differential oracle | [`test/differential/lean-oracle.mjs`](https://github.com/evmts/tevm-ethers/blob/main/test/differential/lean-oracle.mjs): Lean models against the real `TevmProvider`, ethers, and viem | 17,016 vectors, 0 mismatches | `verify.yml`, `fuzz.yml` |
| Benchmark parity | [`bench/stats.mjs`](https://github.com/evmts/tevm-ethers/blob/main/bench/stats.mjs): adapter result equals reference result on every timed iteration | 99,048 checks across 11 cases, 0 failures | `ci.yml` |
| Fail-closed checks | Injected faults: a `sorry` proof (2 guards), a mutated pin, a mutated source span, an unaudited cast, a wrong benchmark expectation | 6 of 6 rejected | `verify.yml` |
| Uphill | [`.agents/uphill/`](https://github.com/evmts/tevm-ethers/blob/main/.agents/uphill/uphill.yaml): 15 metrics in 3 categories | 71 measurements, 0 failing | `uphill.yml` |

The proofs cover the code this package owns and the dependency behavior it relies on:

- **Client resolution.** `new TevmProvider(client)` accepts a client if and only if the selected object has function-valued `send` and `sendBulk`; a `tevm` key always takes precedence; every other value gets one documented `TypeError`.
- **Framing and routing.** With `batchMaxCount: 1`, ethers hands `_send` one payload per request and never an array. A single payload always produces a one-element response carrying the request id, including when the node's handler throws. Each response reaches its own request for any batch order, and a missing response rejects instead of misrouting.
- **Wire format.** QUANTITY encoding round-trips, is injective, and has no leading zeros. ethers' `int256` two's complement and dynamic padding match their closed forms.

The models live in [`verify/lean/TevmEthersSpec/`](https://github.com/evmts/tevm-ethers/tree/main/verify/lean/TevmEthersSpec/). The same definitions compile to the oracle executable, so the differential fuzzer tests the exact functions the theorems are about. Changing a modeled function or upgrading a modeled dependency fails `run_smt_suite.py` until the models are re-reviewed and re-pinned with `--update-pins`.

The audit found and fixed two defects; see [SAFETY.md](https://github.com/evmts/tevm-ethers/blob/main/SAFETY.md#3-audit-findings-and-remediations).

### Benchmarks

`pnpm bench:stats` interleaves cases round-robin, rotates the starting case every round, discards warm-up rounds, and reports order statistics. Results from the run above (40 measured rounds after 5 warm-up rounds, 12 cold samples; raw data in [`bench/results/cloudflare-node26.json`](https://github.com/evmts/tevm-ethers/blob/main/bench/results/cloudflare-node26.json)):

| Case | `@tevm/ethers` median | p95 | p99 | IQR | Reference | Reference median | Ratio |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| send eth_chainId | 1.105 ms | 1.147 ms | 1.591 ms | 29.33 µs | tevm.send | 2.38 µs | 463.76x |
| request eth_chainId (EIP-1193) | 1.103 ms | 1.121 ms | 1.124 ms | 14.80 µs | tevm.send | 1.11 µs | 997.38x |
| getBlockNumber | 1.111 ms | 1.135 ms | 1.142 ms | 18.26 µs | tevm.send | 2.11 µs | 525.74x |
| getBalance | 1.168 ms | 1.208 ms | 1.210 ms | 41.99 µs | tevm.send | 5.60 µs | 208.60x |
| call | 16.900 ms | 18.590 ms | 19.057 ms | 954.89 µs | tevm.send | 16.432 ms | 1.03x |
| Contract read (typed) | 19.739 ms | 21.370 ms | 21.491 ms | 1.167 ms | tevm.send + viem | 20.235 ms | 0.98x |
| Contract read (typed vs ethers.Contract) | 18.803 ms | 21.567 ms | 22.305 ms | 3.206 ms | ethers.Contract | 19.120 ms | 0.98x |
| Interface encodeFunctionData | 39.44 µs | 54.41 µs | 82.62 µs | 10.98 µs | viem | 11.70 µs | 3.37x |
| Interface decodeFunctionResult | 12.68 µs | 50.90 µs | 62.85 µs | 8.18 µs | viem | 1.92 µs | 6.60x |
| _send batch of 8 | 108.47 µs | 166.27 µs | 192.76 µs | 29.94 µs | 8 single _send | 25.00 µs | 4.34x |
| cold start + first getBlockNumber | 11.075 ms | 30.969 ms | 31.903 ms | 8.427 ms | createTevmNode + tevm.send | 8.857 ms | 1.25x |

Ratio is the adapter median divided by the reference median. Timings are machine-specific and no threshold is enforced; result parity is enforced on every iteration.

Two results stand out. First, every request through the ethers provider API takes about 1.1 ms, against a few microseconds for the same request sent straight to the node. ethers drains its request queue from a `setTimeout` callback, so each request waits for a timer tick; once the EVM does real work (`call`, contract reads) the ratio is about 1. Second, `sendBulk` is slower than eight single sends for cheap requests, and `TevmProvider` never uses it through the provider API.

### Documentation site

The docs site lives in `site/` and is built with [vocs](https://vocs.dev) 2.

```sh
pnpm docs:dev     # local dev server
pnpm docs:build   # static build to site/dist/public
pnpm docs:preview # preview the built site
pnpm generate:docs # refresh the Markdown API reference in docs/
```

The Docs workflow builds and uploads the static site. Vercel's Git integration deploys `main` to [ethers.tevm.sh](https://ethers.tevm.sh). General Tevm documentation is at [tevm.sh](https://tevm.sh), and the Tevm node docs are at [node.tevm.sh](https://node.tevm.sh).

## License

[MIT](./LICENSE)

## Tested behavior

The [provider tests](src/TevmProvider.spec.ts) call `eth_chainId` on a fresh memory provider and check that the result is `0x384`. They also use the provider through ethers’ `BrowserProvider`. The [transport tests](src/TevmProvider.transport.spec.ts) check that ethers can decode the reason when a call reverts.

Run the linked tests from the repository root after installing dependencies.

```sh
./node_modules/.bin/vitest run --maxWorkers=1 src/TevmProvider.spec.ts src/TevmProvider.transport.spec.ts src/TevmProvider.requests.spec.ts src/TevmProvider.logs.spec.ts src/contract/Contract.spec.ts src/contract/Interface.behavior.spec.ts src/jsonRpcAutomining.spec.ts
```

If you change a linked test, update this page in the same change. [How Smithers checks the links](https://github.com/smithersai/action/blob/2c1ef951d3fdb397325333f7c3a26429e5a315af/docs/impact.md)
