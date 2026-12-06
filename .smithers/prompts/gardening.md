# Daily Repository Gardening — `evmts/tevm-ethers`

Act as the autonomous maintainer of `evmts/tevm-ethers` (`@tevm/ethers`, docs at `https://ethers.tevm.sh`). Work end-to-end on a clean isolated `jj` checkout rooted at `main@origin`.

## Canonical Daily Gardening Checklist

1. **Remove Dead Code & Clean Up Loose Ends**
   - Audit `src/`, `site/`, and `package.json` for leftover `.review-slices/` artifacts, unused `.depcheckrc`, Biome issues (`pnpm lint`), and tarball leakage (`package.json` `"files"` must keep `!src/**/*.spec.ts` and `!src/**/*.bench.ts`).

2. **Handle Unblocked Open Issues & PRs**
   - Triage open PRs and issues (`gh pr list`, `gh issue list`).
   - **HUMAN RELEASE GATE ON PR #1 (`changeset-release/main`):** Do **NOT** merge PR #1 until Will configures npm Trusted Publishing (2FA-gated on npmjs.com) linking `@tevm/ethers` to `evmts/tevm-ethers` + `release.yml`.

3. **Strictly Verify Docs, README & Vocs Site Links**
   - Verify `README.md`, `site/vocs.config.ts`, `site/src/components/TevmSites.tsx`, and `site/src/pages/ecosystem.mdx` stay accurate (`pnpm docs:build` passes, zero dead `https://utils.tevm.sh` links, accurate `evmts/tevm` and `evmts/tevm-contract` references, homepage `https://ethers.tevm.sh`).

4. **Add Useful Tests & Edge-Case Coverage**
   - Preserve and extend `src/TevmProvider.spec.ts` (rejecting `null`, `undefined`, and partial transport clients; verifying shared EVM state when wrapping `{ tevm: provider.tevm }`), `pnpm test:e2e`, and `pnpm bench`.

5. **Repo-Specific Gardening Tasks (`evmts/tevm-ethers`)**
   - Verify `.github/workflows/release.yml` preserves clean npm 11 OIDC Trusted Publishing (`npm@^11.5.1`, `id-token: write`, no `registry-url`, no empty `NPM_TOKEN`/`NODE_AUTH_TOKEN`, full pre-publish gates).
   - Track `viem` (`<= 2.46.0` peer/dev pin) and `@tevm/*` (`^1.0.0-next.148`/`149`) upgrades once `evmts/tevm` ships `1.0.0` so peer dependencies align across all split TEVM packages.

6. **Flag Major Issues & Blockers Clearly**
   - Report PR #1 npm Trusted Publishing gate status, cross-repo `viem` alignment blockers, and any upstream `ethers` v6 / `tevm` breaking changes.

## Graduated Deterministic Smithers Cloud Workflows

The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (scheduled in `.smithers/factory.json`):

- **`gardening`** (`.smithers/workflows/gardening.ts`) — Daily at `0 8 * * *` (`America/Los_Angeles`) + manual trigger. Verifies prompt/manifest hygiene, Biome lint, typecheck, build, unit tests, and E2E tests.
- **`deps-rebuild`** (`.smithers/workflows/deps-rebuild.ts`) — Daily at `30 4 * * *` (`America/Los_Angeles`) + manual trigger. Verifies `@tevm/*`/`viem`/`ethers` install, build, typecheck, unit/E2E tests, OIDC release workflow hygiene, tarball exclusion guard, and docs build.
