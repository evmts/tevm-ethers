import { readFileSync } from 'node:fs'
import { check, flush, isProduction, metric, run, walk } from './lib.mjs'

// 1. SAFETY.md registry must match the scanner exactly.
const audit = run('python3', ['scripts/check-safety-audit.py'])
check('safety-audit', 'SAFETY.md', audit.ok, audit.stderr.trim().split('\n')[0])

// 2. Per-file counts from the audit scanner (the tool that owns these rules).
const dump = run('python3', ['scripts/check-safety-audit.py', '--dump-json'])
if (!dump.ok) {
	console.error(dump.stderr)
	process.exit(1)
}
const inventory = JSON.parse(dump.stdout)
const perFile = new Map(inventory.files.map((file) => [file, { any: 0, cast: 0, suppress: 0 }]))
for (const scope of inventory.scopes) {
	const totals = perFile.get(scope.file)
	for (const kind of Object.keys(totals)) totals[kind] += scope.ops[kind] ?? 0
}
for (const [file, totals] of perFile) {
	metric('any-types', file, totals.any)
	metric('type-casts', file, totals.cast)
	check('no-checker-suppressions', file, totals.suppress === 0, `${totals.suppress} suppression directive(s)`)
}

// 3. Deferred-work markers in production source.
for (const file of walk('src').filter(isProduction)) {
	const marker = readFileSync(file, 'utf8').match(/\b(TODO|FIXME|XXX|HACK)\b/)
	check('no-todo-markers', file, !marker, marker ? `contains ${marker[0]}` : undefined)
}

flush()
