import { Flow } from '@smthrs/flow'
import { Node } from '@smthrs/plan'
import { CiJob } from '@smthrs/sandbox'
import { Schema } from 'effect'

const depsBuildTest = CiJob.make('deps-build-test', {
	steps: [
		{
			name: 'check-tevm-viem-files',
			run: 'node -e \'const p = JSON.parse(require("node:fs").readFileSync("package.json", "utf8")); if (!["!src/**/*.spec.ts", "!src/**/*.bench.ts"].every((glob) => p.files?.includes(glob))) { console.error("package.json files must exclude spec and bench files"); process.exit(1); } console.log("tevm =", p.peerDependencies?.tevm, "viem =", p.peerDependencies?.viem, "ethers =", p.peerDependencies?.ethers);\'',
			timeoutSeconds: 60,
		},
		{
			name: 'install-build-test',
			run: 'pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm test:e2e',
			timeoutSeconds: 360,
		},
	],
})

const oidcAndDocsHygiene = CiJob.make('oidc-and-docs-hygiene', {
	steps: [
		{
			name: 'verify-oidc-and-links',
			run: 'test -s .github/workflows/release.yml && grep -q "id-token: write" .github/workflows/release.yml && ! grep -q "registry-url:" .github/workflows/release.yml && ! grep -q "NPM_TOKEN" .github/workflows/release.yml && ! grep -rn "utils.tevm.sh" site/ README.md',
			timeoutSeconds: 60,
		},
		{
			name: 'build-docs-site',
			run: 'pnpm install --frozen-lockfile && pnpm docs:build',
			timeoutSeconds: 240,
		},
	],
})

export default Flow.make('deps-rebuild', {
	description:
		'Daily @tevm/*, viem, and ethers dependency rebuild, OIDC release workflow guard, and docs build check for evmts/tevm-ethers.',
	capabilities: ['sandbox:job'],
	modelInvocable: true,
	payload: {
		run: Schema.String,
		repo: Schema.String,
		sha: Schema.String,
		ref: Schema.String,
		event: Schema.String,
	},
	success: Schema.Struct({
		depsBuildTest: CiJob.Result,
		oidcAndDocsHygiene: CiJob.Result,
	}),
	body: (target) =>
		Node.all({
			depsBuildTest: depsBuildTest.call(target),
			oidcAndDocsHygiene: oidcAndDocsHygiene.call(target),
		}),
})
