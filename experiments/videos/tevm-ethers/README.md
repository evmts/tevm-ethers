# tevm-ethers videos

Source for three silent, captioned videos about `evmts/tevm-ethers` at `29199019fbac8e2b0fd80e6c4d1367f22cbab910`. All figures are a snapshot from 25 December 2026.

| Video | Length | Story |
| --- | --- | --- |
| `state` | 84 s | `main` is ahead of npm, and a fresh npm install currently fails to import |
| `product` | 71 s | Test an ERC-20 allowance without a node, including the case that must fail |
| `engineering` | 87 s | Follow one `getBalance()` and find where its millisecond goes |

The output is 1280x720 H.264 at 24 fps with no audio track. Captions are drawn into the picture, embedded as a `mov_text` track, and saved in `captions/*.vtt`. The embedded track is off by default so that players do not show the text twice.

## Render and check

You need Python 3.13 with Pillow 13.0.0, ffmpeg and ffprobe (6.1.1 was used), and the Liberation Sans and JetBrains Mono fonts under `/usr/share/fonts/truetype`. If the fonts are elsewhere, change `FONT_DIR` in `kit.py`.

```sh
pip install -r requirements.txt
python3 render.py all --captions            # rewrite captions/*.vtt from the scenes
python3 render.py all --out out             # one ffmpeg thread; or name one video
python3 render.py state --still 12 40       # PNG previews
python3 check.py --repo ../../.. --movies out
```

`check.py` tests caption timing and coverage, reading speed, text clipping and overlap, code excerpts against the repository, and the streams, duration, embedded captions and sample frames of each MP4. Captions set the timing: edit a caption in `scenes_*.py` and its scene follows.

## Regenerate the evidence

Build the repository first with Node 26 and pnpm 12: `pnpm install --frozen-lockfile && pnpm build`. Then run these from the repository root, with `B=experiments/videos/tevm-ethers`:

| File in `evidence/` | Command |
| --- | --- |
| `registry.json` | `python3 $B/collect_registry.py` |
| `install-check.txt` | `bash $B/examples/install-check.sh <scratch directory>` |
| `releases.json` | `node $B/examples/probe-release.mjs <directory>` for `next.148`, `rc.151` and this repository, joined in one array |
| `allowance.txt` | `node $B/examples/allowance.mjs` |
| `trace.json` | `node $B/examples/trace-request.mjs 400` |
| `bench.json` | copy of `bench/results/cloudflare-node26.json` |

Tevm can print JSON log lines (`{"level":...}`) to stdout. Remove them before saving a file, then run `pnpm format` for the JSON files. Registry data and timings will differ on a later run.

## Sources

Repository files are at the commit above.

- State: `README.md`, `CHANGELOG.md`, `LICENSE`, `package.json`, `pnpm-lock.yaml`, `site/src/pages/guides/testing.mdx`, and `https://registry.npmjs.org/<package>` for each package in `evidence/registry.json`, retrieved on 25 December 2026.
- Product: `examples/allowance.mjs`, which uses the `ERC20` contract from `@tevm/contract` 1.0.1.
- Engineering: `src/TevmProvider.js`, `SAFETY.md` section 3, `bench/results/cloudflare-node26.json`, ethers 6.17.0 `lib.esm/providers/provider-jsonrpc.js` (`send` and the drain timer), and `requestProcedure.js` and `eth/getBalanceProcedure.js` in `@tevm/actions` 1.0.0-next.149.

## Limits

- npm downloads, GitHub stars and issues, dependents and named users were not available. The state video says so and gives no estimates.
- The import failure affects ES modules. `require('@tevm/ethers')` still loaded in the same installs, which is how `probe-release.mjs` tests the npm releases.
- The date for `main` is the timestamp in GitHub's source archive.
- `trace-request.mjs` wraps `_send` and `node.send`, so its small stages include some timer overhead. "ethers queue" is everything before `_send` starts. It ran on a shared machine; the benchmark figures are the project's own.
