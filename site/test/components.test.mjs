// Run node --test test/components.test.mjs with happy-dom on NODE_PATH
// in addition to the site's React, React DOM and TypeScript dependencies.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MANAGERS } from '../src/components/installCommands.ts'
import { act, InstallCommand, ProviderComparison, render, TypedContractDemo } from './render.mjs'

function comparison(t, reducedMotion = false) {
	const demo = render(t, ProviderComparison)
	demo.window.matchMedia = (query) => ({ matches: reducedMotion && query === '(prefers-reduced-motion: reduce)' })
	const button = demo.container.querySelector('button')
	return { ...demo, button, run: () => act(() => button.click()) }
}

// Absolute, exclusive deadlines for each stage, independent of the component's
// accumulation of durations and its ordering of scheduled callbacks.
const deadlines = {
	remote: [2, 182, 602, 952, 955],
	tevm: [1, 5, 6],
}

// Use -1 for the idle frame before any scheduled callbacks have run.
function checkFrame({ container }, ms) {
	for (const [kind, ends] of Object.entries(deadlines)) {
		const lane = container.querySelector(`[data-kind="${kind}"]`)
		const steps = lane.querySelectorAll('.tevm-provider-step')
		const total = ends.at(-1)
		const done = ms >= total
		const context = `${kind} at ${ms}ms`
		assert.equal(steps.length, ends.length, context)
		for (const [i, step] of steps.entries()) {
			const start = ends[i - 1] ?? 0
			assert.equal(step.dataset.active, String(start <= ms && ms < ends[i]), `${context}, active step ${i}`)
			assert.equal(step.dataset.done, String(ms >= ends[i]), `${context}, completed step ${i}`)
		}
		const result = lane.querySelector('.tevm-provider-result')
		assert.equal(result.dataset.done, String(done), context)
		assert.equal(result.firstElementChild.textContent, done ? '0x0000…0de0b6b3a7640000' : 'waiting…', context)
		assert.equal(result.querySelector('.tevm-provider-latency').textContent, done ? `${total} ms total` : '', context)
		const elapsed = lane.querySelector('.tevm-provider-lane-header').lastElementChild
		assert.equal(elapsed.textContent, done ? `${total} ms` : '—', context)
	}
}

test('both lanes follow the simulated timeline through the end of the cooldown', (t) => {
	const demo = comparison(t)
	checkFrame(demo, -1)
	assert.equal(demo.button.disabled, false)
	demo.run()
	assert.equal(demo.button.disabled, true)
	for (let ms = 0; ms <= 1055; ms++) {
		demo.advance(ms === 0 ? 0 : 1)
		checkFrame(demo, ms)
		assert.equal(demo.button.disabled, ms < 1055, `run control at ${ms}ms`)
	}
})

test('a second run resets both results and cannot restart during a call or cooldown', (t) => {
	const demo = comparison(t)
	demo.run()
	demo.advance(6)
	demo.run()
	demo.advance(949)
	checkFrame(demo, 955)
	demo.run()
	demo.advance(100)
	assert.equal(demo.button.disabled, false)
	demo.run()
	checkFrame(demo, -1)
	demo.advance(5)
	checkFrame(demo, 5)
	demo.advance(1)
	checkFrame(demo, 6)
})

test('reduced motion shows both final results immediately and keeps run enabled', (t) => {
	const demo = comparison(t, true)
	const scheduled = t.mock.method(globalThis, 'setTimeout')
	checkFrame(demo, -1)
	demo.run()
	checkFrame(demo, 955)
	assert.equal(demo.button.disabled, false)
	assert.equal(scheduled.mock.callCount(), 0)
})

test('leaving the comparison before the first tick cancels all pending work', (t) => {
	const demo = comparison(t)
	const scheduled = t.mock.method(globalThis, 'setTimeout')
	const cleared = t.mock.method(globalThis, 'clearTimeout')
	demo.run()
	const pending = new Set(scheduled.mock.calls.map((call) => call.result))
	assert.ok(pending.size > 0)
	demo.unmount()
	assert.deepEqual(new Set(cleared.mock.calls.map((call) => call.arguments[0])), pending)
})

function choices(container, groupName) {
	const group = container.querySelector(`[role="group"][aria-label="${groupName}"]`)
	const buttons = [...group.querySelectorAll('button')]
	function check(name) {
		const selected = buttons.filter((button) => button.getAttribute('aria-pressed') === 'true')
		assert.deepEqual(
			selected.map((button) => button.textContent),
			[name],
		)
	}
	function select(name) {
		const button = buttons.find((item) => item.textContent === name)
		assert.ok(button, `Missing ${groupName} option ${name}`)
		act(() => button.click())
		check(name)
	}
	return { check, select }
}

test('the selected method, call and inferred result agree across all 16 method transitions', (t) => {
	const { container } = render(t, TypedContractDemo)
	const methods = choices(container, 'Token method')
	const signatures = {
		balanceOf: { args: 1, type: 'bigint' },
		transfer: { args: 2, type: 'ContractTransactionResponse' },
		allowance: { args: 2, type: 'bigint' },
		symbol: { args: 0, type: 'string' },
	}
	function checkPanels(name) {
		const [call, result] = container.querySelectorAll('.tevm-typed-panel-body')
		const match = call.textContent.match(/^const (\w+) = await token\.(\w+)\((.*)\)$/s)
		assert.ok(match, call.textContent)
		const [, variable, method, args] = match
		assert.equal(method, name)
		assert.equal(args.trim() ? args.split(',').length : 0, signatures[name].args, name)
		assert.equal(result.firstElementChild.textContent, `${variable}: ${signatures[name].type}`, name)
	}
	methods.check('balanceOf')
	checkPanels('balanceOf')
	for (const from of Object.keys(signatures)) {
		for (const to of Object.keys(signatures)) {
			methods.select(from)
			checkPanels(from)
			methods.select(to)
			checkPanels(to)
		}
	}
})

function installer(t, writeText) {
	t.mock.getter(globalThis, 'navigator', () => ({ clipboard: { writeText } }))
	const { container, advance } = render(t, InstallCommand)
	const managers = choices(container, 'Package manager')
	const copy = () => container.querySelector('button[aria-live="polite"]')
	const command = () => container.querySelector('.tevm-install-code').textContent
	managers.check('pnpm')
	assert.equal(command(), MANAGERS.pnpm)
	function select(manager) {
		managers.select(manager)
		assert.equal(command(), MANAGERS[manager])
	}
	return { select, copy, advance }
}

test('pending copy feedback belongs only to the uninterrupted selection that started it', async (t) => {
	const managers = ['npm', 'pnpm', 'yarn', 'bun']
	let pending
	const writes = []
	const demo = installer(t, (command) => {
		writes.push(command)
		return pending.promise
	})

	async function checkCopy(start, via, end, outcome) {
		const context = `${start} → ${via} → ${end}, ${outcome}`
		// Start a fresh selection even when consecutive cases share a manager.
		demo.select(start === 'npm' ? 'pnpm' : 'npm')
		demo.select(start)
		pending = Promise.withResolvers()
		act(() => demo.copy().click())
		assert.deepEqual(writes.splice(0), [MANAGERS[start]], context)
		demo.select(via)
		demo.select(end)
		assert.equal(demo.copy().textContent, 'Copy', context)
		await act(async () => {
			if (outcome === 'Copied') pending.resolve()
			else pending.reject(new Error('Clipboard unavailable'))
		})
		const uninterrupted = start === via && via === end
		assert.equal(demo.copy().textContent, uninterrupted ? outcome : 'Copy', context)
	}

	// All 4³ selection paths, including A → B → A, with both clipboard outcomes.
	for (const start of managers) {
		for (const via of managers) {
			for (const end of managers) {
				await checkCopy(start, via, end, 'Copied')
				await checkCopy(start, via, end, 'Retry')
			}
		}
	}
})

test('retry copies the default pnpm command and success expires at 1800 ms', async (t) => {
	const writes = []
	const demo = installer(t, async (command) => {
		writes.push(command)
		if (writes.length === 1) throw new Error('Clipboard unavailable')
	})
	await act(async () => demo.copy().click())
	assert.equal(demo.copy().textContent, 'Retry')
	demo.advance(1800)
	assert.equal(demo.copy().textContent, 'Retry')
	await act(async () => demo.copy().click())
	assert.deepEqual(writes, [MANAGERS.pnpm, MANAGERS.pnpm])
	demo.advance(1799)
	assert.equal(demo.copy().textContent, 'Copied')
	demo.advance(1)
	assert.equal(demo.copy().textContent, 'Copy')
})
