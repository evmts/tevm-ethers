import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { MANAGERS } from '../src/components/installCommands.ts'

const read = (path) => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')

const toCommands = (matches) => Object.fromEntries([...matches].map((match) => [match[1], match[2]]))

const packageName = (specifier) => {
	const parts = specifier.split('/')
	return parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
}

test('homepage install commands match the getting started guide', async () => {
	const guide = await read('pages/getting-started.mdx')
	const documented = toCommands(guide.matchAll(/^```bash \[(\w+)\]\n(.+)\n```$/gm))
	assert.equal(Object.keys(documented).length, 4)
	assert.deepEqual(MANAGERS, documented)
	const testing = await read('pages/guides/testing.mdx')
	assert.ok(testing.split('\n').includes(MANAGERS.pnpm))
})

test('setup instructions link to the dependency overrides before installation', async () => {
	for (const path of ['pages/index.mdx', 'pages/guides/testing.mdx']) {
		const text = await read(path)
		const link = text.indexOf('/getting-started#install')
		const install = text.search(/<InstallCommand|^pnpm add/m)
		assert.ok(link >= 0 && link < install, path)
	}
})

test('testing guide installs every package it imports', async () => {
	const guide = await read('pages/guides/testing.mdx')
	const installed = new Set(
		[...guide.matchAll(/^pnpm add (.+)$/gm)]
			.flatMap((match) => match[1].split(' '))
			.map((specifier) => specifier.replace(/(?!^)@.*$/, '')),
	)
	const imported = new Set([...guide.matchAll(/from '([^']+)'/g)].map((match) => packageName(match[1])))
	assert.deepEqual(
		[...imported].filter((name) => !installed.has(name)),
		[],
	)
})

test('loggingLevel row keeps every option in its two table cells', async () => {
	const guide = await read('pages/guides/provider.mdx')
	const row = guide.split('\n').find((line) => line.startsWith('| `loggingLevel`'))
	assert.ok(row)
	for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
		assert.ok(row.includes(`'${level}'`))
	}
	assert.equal(row.split(/(?<!\\)\|/).length, 4)
})

test('TevmProvider reference documents the getLogs override', async () => {
	assert.match(await read('pages/api/tevm-provider.mdx'), /^## `provider\.getLogs\(filter\)`$/m)
})

test('Contract links to the full generic type heading', async () => {
	const types = await read('pages/api/types.mdx')
	const heading = types.match(/^## `(TypesafeEthersContract<[A-Za-z]+>)`$/m)
	assert.ok(heading, 'Expected the generic contract type in the API reference')
	const fragment = heading[1].replace(/[<>]/g, '').toLowerCase()
	const contract = await read('pages/api/contract.mdx')
	const link = contract.match(/\[`TypesafeEthersContract`\]\(([^)]+)\)/)
	assert.equal(link?.[1], `/api/types#${fragment}`)
})
