import { execFileSync } from 'node:child_process'
import { appendFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const out = process.env.UPHILL_METRICS
if (!out) {
	console.error('UPHILL_METRICS is not set')
	process.exit(1)
}

const lines = []
const quote = (text) => JSON.stringify(String(text))

/** Queues one metric line: `metric [item] value [note <text>]`. */
export const metric = (name, item, value, note) => {
	const parts = [name]
	if (item !== undefined) parts.push(quote(item))
	parts.push(String(value))
	if (note) parts.push(`note ${quote(note)}`)
	lines.push(parts.join(' '))
}
export const check = (name, item, passed, note) =>
	metric(name, item, passed ? 'pass' : 'fail', passed ? undefined : note)
export const flush = () => appendFileSync(out, `${lines.join('\n')}\n`)

/** Every file under `dir`, as repo-relative POSIX paths, sorted. */
export const walk = (dir) => {
	const found = []
	const visit = (current) => {
		for (const entry of readdirSync(current).sort()) {
			const path = join(current, entry)
			if (statSync(path).isDirectory()) {
				if (entry !== 'node_modules' && entry !== '.lake' && entry !== 'dist') visit(path)
			} else {
				found.push(path.split('\\').join('/'))
			}
		}
	}
	visit(dir)
	return found
}

/** Runs a command and returns `{ ok, stdout, stderr }` without throwing. */
export const run = (command, args) => {
	try {
		return {
			ok: true,
			stdout: execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
			stderr: '',
		}
	} catch (error) {
		return { ok: false, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? error.message) }
	}
}

/** A Lean character such as `'"'`, which does not start a string. A prime can also end a name. */
const leanChar = /(?<![\w'!?])'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)|[^\\'\n])'/y

/** Removes Lean block comments, line comments, strings, and characters, keeping newlines. */
export const stripLean = (text) => {
	let result = ''
	let depth = 0
	for (let i = 0; i < text.length; i++) {
		const two = text.slice(i, i + 2)
		if (two === '/-') {
			depth++
			i++
		} else if (depth > 0 && two === '-/') {
			depth--
			i++
		} else if (depth > 0) {
			if (text[i] === '\n') result += '\n'
		} else if (two === '--') {
			while (i < text.length && text[i] !== '\n') i++
			result += '\n'
		} else if (text[i] === '"') {
			i++
			while (i < text.length && text[i] !== '"') {
				if (text[i] === '\\') i++
				if (text[i] === '\n') result += '\n'
				i++
			}
		} else {
			leanChar.lastIndex = i
			const char = leanChar.exec(text)
			if (char) i += char[0].length - 1
			else result += text[i]
		}
	}
	return result
}

export const isProduction = (path) => /\.(js|ts)$/.test(path) && !/\.(spec|bench|test)\.(js|ts)$/.test(path)
