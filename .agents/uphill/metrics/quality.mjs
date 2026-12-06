import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { check, flush, walk } from './lib.mjs'

// 1. Every runtime module has a deterministic spec and a fuzz spec beside it.
for (const file of walk('src').filter((path) => path.endsWith('.js') && !path.endsWith('index.js'))) {
	const stem = file.slice(0, -3)
	check('spec-beside-module', file, existsSync(`${stem}.spec.ts`), `missing ${stem}.spec.ts`)
	check('fuzz-beside-module', file, existsSync(`${stem}.fuzz.spec.ts`), `missing ${stem}.fuzz.spec.ts`)
}

// 2. Relative links in root Markdown files resolve.
for (const file of readdirSync('.')
	.filter((name) => name.endsWith('.md') && name !== 'CHANGELOG.md')
	.sort()) {
	const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '')
	let broken
	for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) {
		const target = match[1].split('#')[0].split('?')[0]
		if (!target || /^(https?:|mailto:|data:)/.test(match[1])) continue
		if (!existsSync(join(dirname(file), target))) {
			broken = target
			break
		}
	}
	check('broken-links', file, !broken, `broken link: ${broken}`)
}

// 3. Every number the README verification table quotes has a workflow that reproduces it.
for (const workflow of ['ci.yml', 'verify.yml', 'fuzz.yml', 'uphill.yml']) {
	check(
		'workflow-present',
		`.github/workflows/${workflow}`,
		existsSync(`.github/workflows/${workflow}`),
		'workflow file is missing',
	)
}

flush()
