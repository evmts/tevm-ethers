import { readFileSync } from 'node:fs'
import { check, flush, metric, run, stripLean, walk } from './lib.mjs'

// 1. Lean 4 proofs: no soundness bypass, every theorem audited for axioms.
let theorems = 0
for (const file of walk('verify/lean').filter((path) => path.endsWith('.lean'))) {
	const code = stripLean(readFileSync(file, 'utf8'))
	const bypass = code.match(/\b(sorry|admit|native_decide|implemented_by)\b|^\s*(?:private\s+|protected\s+)?axiom\b/m)
	const line = bypass ? code.slice(0, bypass.index).split('\n').length : 0
	check(
		'lean-no-sorry',
		file,
		!bypass,
		bypass ? `line ${line}: \`${bypass[0].trim()}\` bypasses the kernel` : undefined,
	)
	if (!file.includes('/TevmEthersVerify/')) continue
	const declared = [...code.matchAll(/^\s*theorem\s+([A-Za-z_][\w']*)/gm)].map((match) => match[1])
	const audited = new Set([...code.matchAll(/^\s*#audit_proof\s+([A-Za-z_][\w']*)/gm)].map((match) => match[1]))
	const missing = declared.filter((name) => !audited.has(name))
	theorems += declared.length
	check('lean-audited', file, missing.length === 0, `no #audit_proof for: ${missing.join(', ')}`)
}
metric('lean-theorems', undefined, theorems)

// 2. SMT-LIB2 proofs and source pins. `--check-pins` needs no solver.
const proofs = walk('verify/smt/proofs').filter((path) => path.endsWith('.smt2') && path.split('/').length === 4)
metric('smt-proofs', undefined, proofs.length)
const pins = run('python3', ['verify/smt/run_smt_suite.py', '--check-pins'])
check('smt-pins', 'verify/smt/model_pins.json', pins.ok, pins.stderr.trim().split('\n')[0])

// 3. Fuzz properties: fast-check properties in fuzz specs plus request kinds in the Lean differential harness.
let properties = 0
for (const file of walk('src').filter((path) => path.endsWith('.fuzz.spec.ts'))) {
	properties += (readFileSync(file, 'utf8').match(/\bfc\.assert\(/g) ?? []).length
}
const differential = readFileSync('test/differential/lean-oracle.mjs', 'utf8')
const kinds = new Set([...differential.matchAll(/\badd\('([A-Z])'/g)].map((match) => match[1]))
metric('fuzz-properties', undefined, properties + kinds.size)

flush()
