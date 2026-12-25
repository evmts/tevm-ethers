# PORT-4019: what-if sweeps over a Tevm node

**Decision: EXPERIMENT.** Not part of the published package; nothing in `src/` changes.

The job: see how a contract behaves across thousands of inputs and state changes, for example the
slippage of every trade size under every liquidity shock. Today each `provider.call` copies the whole
VM, so a 100 x 100 grid takes about four minutes. This prototype pins the node's state, runs the grid
in [revm](https://github.com/bluealloy/revm) compiled to WebAssembly, and returns every cell.

```js
const sweep = await Sweep.open(provider) // any TevmProvider, in-memory or forked
const result = await sweepMethod(sweep, pool, 'quote', [0n], [
	{ arg: 'amountIn', values: amounts },
	{ address: poolAddress, slot: 1n, values: depths }, // storage override
])
result.uint(cell) // throws for a cell that did not succeed
```

Missing state is discovered by running cells against placeholders, fetching every missing key at once
through Tevm's state manager, and running those cells again. Placeholder results are never reported.

## Results

Node 22.24, 4-vCPU Xeon 2.1 GHz, `@tevm/*` 1.0.0-next.148/149; range of three benchmark runs.

| Work | Today | One shared EthereumJS VM | Sweep |
| --- | ---: | ---: | ---: |
| 10,000-cell grid, snapshot to decoded numbers | 235-242 s (extrapolated from 200 cells) | 8.8-9.3 s | 189-191 ms median, 212-230 ms p95 |
| Same grid, node holding 20,000 more slots | 363-403 ms per cell | not measured | 504-539 ms median |
| 500 balances, cold fork, 50 ms simulated RPC delay | 11.7-12.4 s, 1,500 requests | not measured | 217-231 ms, 503 requests |

All 10,000 cells matched the shared VM on status and return data. The checks also compare gas.

`thresholds.json` was fixed before the first measurement:

| Threshold | Result |
| --- | --- |
| Grid p95 at most 100 ms | **fails** (212-230 ms) |
| At least 10x faster than the shared VM | passes (46-49x) |
| No mismatches | passes |
| Engine at most 512,000 bytes gzipped | passes (424,456) |
| 500 forked balances in at most 1 s | passes |

Move to SWITCH only if every threshold passes, in a browser as well as Node, on real forked contracts.
Drop the engine if any supported cell disagrees with Tevm. The shared-VM result shows that a large
part of the gain is available without a new engine, by copying the VM once per batch. The fork gain
comes from fetching in waves, which EthereumJS could do too.

## Limits

- Cancun and Prague only. `BLOCKHASH` and Tevm's JavaScript precompiles are reported as `unsupported`.
- One call per cell, no transaction sequences, logs or traces.
- The sender's own balance, if a contract reads it, may differ: Tevm tops it up to cover gas.
- A wave sends all missing keys at once (500 concurrent requests above). A public RPC may need batching.
- The fork test uses a local stand-in with a fixed delay, not a real network.

## Run

Needs the repository's dependencies, `solc` 0.8.30 and Rust with the `wasm32-unknown-unknown` target.

```sh
(cd engine && cargo build --release --target wasm32-unknown-unknown)
node build.mjs engine/target/wasm32-unknown-unknown/release/port4019_sweep.wasm
node --test sweep.check.mjs
node bench.mjs --runs 20
node demo.mjs
```
