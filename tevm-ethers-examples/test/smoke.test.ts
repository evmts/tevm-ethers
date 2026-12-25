import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decodeBytes32String, makeError, parseUnits } from 'ethers'
import { openVault } from '../vesting-payday/chain.ts'
import { decodeRevert, grantKey } from '../vesting-payday/payday.ts'

const root = new URL('..', import.meta.url)
const rehearse = 'node vesting-payday/rehearse.ts'

function run(command: string) {
	const { status, stdout, stderr } = spawnSync(process.execPath, command.split(' ').slice(1), {
		cwd: root,
		encoding: 'utf8',
	})
	return { status, output: stdout + stderr }
}

// The README transcripts are the expected output, so the docs cannot drift from the code.
const readme = readFileSync(new URL('README.md', root), 'utf8')
const transcripts = new Map(
	[...readme.matchAll(/```console\n\$ (.+)\n([\s\S]*?)```/g)].map(([, command, output]) => [command, output]),
)

for (const [command, status] of [
	[`${rehearse} --through 90`, 0],
	[`${rehearse} --through 180`, 1],
	[`${rehearse} --through 180 --top-up 4300`, 0],
] as const) {
	test(`README transcript: ${command}`, () => {
		assert.deepEqual(run(command), { status, output: transcripts.get(command) })
	})
}

test('the suggested top-up is the smallest that works', () => {
	const { status, output } = run(`${rehearse} --through 180 --top-up 4299`)
	assert.equal(status, 1)
	assert.match(output, /SHORTFALL on day 180: GR-105 is due 3,600 PAY, the vault holds 3,599 PAY\./)
	assert.match(output, /--top-up 4300\n/)
})

test('a bad option exits with usage instead of a rehearsal', () => {
	const { status, output } = run(`${rehearse} --through soon`)
	assert.equal(status, 2)
	assert.match(output, /^--through must be a whole number of days, 30 or more\nusage: /)
})

test('decodeRevert reads custom errors from Tevm and from nodes that return plain revert data', async () => {
	const { provider, vault } = await openVault(0n)
	try {
		const error = await vault.release.estimateGas(grantKey('GR-105')).catch((reason: unknown) => reason)
		const fromTevm = decodeRevert(vault.interface, error)
		assert.equal(fromTevm?.name, 'NothingDue')
		assert.equal(decodeBytes32String(fromTevm.args.id), 'GR-105')
	} finally {
		provider.destroy()
	}

	const args = [grantKey('GR-103'), parseUnits('900'), parseUnits('200')]
	const plain = makeError('execution reverted', 'CALL_EXCEPTION', {
		action: 'estimateGas',
		data: vault.interface.encodeErrorResult('VaultShortfall', args),
		reason: null,
		invocation: null,
		revert: null,
		transaction: { to: null, data: '0x' },
	})
	assert.deepEqual(decodeRevert(vault.interface, plain)?.args.toArray(), args)
	assert.equal(decodeRevert(vault.interface, new Error('socket closed')), null)
})
