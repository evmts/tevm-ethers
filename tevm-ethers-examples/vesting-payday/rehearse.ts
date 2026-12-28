import { parseArgs } from 'node:util'
import { EventLog, formatUnits, parseUnits } from 'ethers'
import { advanceTo, openVault, plan } from './chain.ts'
import { grantKey, type Hex, runPayday } from './payday.ts'

const command = 'node vesting-payday/rehearse.ts'
const plain = (amount: bigint) => formatUnits(amount).replace(/\.0$/, '')
const tokens = (amount: bigint) => `${plain(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} PAY`

const { lastPayday, topUp } = readOptions()
const funding = parseUnits(plan.vaultFunding) + topUp
const { provider, token, vault } = await openVault(funding)

try {
	console.log(`Vault opens with ${tokens(funding)} for ${plan.grants.length} grants.\n`)
	const start = await vault.start()
	const at = (day: number) => start + BigInt(day) * 86_400n
	const ids = plan.grants.map((grant) => grant.id)

	for (let day = plan.paydayEveryDays; day <= lastPayday; day += plan.paydayEveryDays) {
		await advanceTo(provider, at(day))
		const { paid, shortfall } = await runPayday(vault, ids)
		const total = paid.reduce((sum, payment) => sum + payment.amount, 0n)
		const left = await token.balanceOf((await vault.getAddress()) as Hex)
		console.log(
			`day ${String(day).padStart(3)}  paid ${paid.length}  ${tokens(total).padStart(10)}  left ${tokens(left).padStart(10)}`,
		)

		if (shortfall) {
			let owed = 0n
			for (const id of ids) owed += await vault.vestedAt(grantKey(id), at(lastPayday))
			const needed = owed - parseUnits(plan.vaultFunding)
			console.error(
				[
					`\nSHORTFALL on day ${day}: ${shortfall.id} is due ${tokens(shortfall.needed)}, the vault holds ${tokens(shortfall.available)}.`,
					`Add ${tokens(needed)} before then to cover every payday through day ${lastPayday}. Check it with:`,
					`  ${command} --through ${lastPayday} --top-up ${plain(needed)}`,
				].join('\n'),
			)
			process.exitCode = 1
			break
		}
	}

	if (!process.exitCode) {
		const events = (await vault.queryFilter(vault.filters.Released())).filter((event) => event instanceof EventLog)
		const released = events.reduce((sum, event) => sum + event.args.amount, 0n)
		let received = 0n
		// One payee can hold several grants.
		const payees = new Set(plan.grants.map((grant) => grant.payee.toLowerCase() as Hex))
		for (const payee of payees) received += await token.balanceOf(payee)
		if (released !== received) {
			throw new Error(`Released events say ${tokens(released)} but payees hold ${tokens(received)}`)
		}
		console.log(
			`\nOK: ${events.length} Released events total ${tokens(released)}, and payees hold ${tokens(received)}.`,
		)
	}
} finally {
	provider.destroy()
}

function readOptions() {
	try {
		const { values } = parseArgs({
			options: { through: { type: 'string', default: '90' }, 'top-up': { type: 'string', default: '0' } },
		})
		const through = Number(values.through)
		if (!Number.isInteger(through) || through < plan.paydayEveryDays) {
			throw new Error(`--through must be a whole number of days, ${plan.paydayEveryDays} or more`)
		}
		const topUp = parseUnits(values['top-up'])
		if (topUp < 0n) throw new Error('--top-up cannot be negative')
		return { lastPayday: through - (through % plan.paydayEveryDays), topUp }
	} catch (error) {
		console.error(
			`${error instanceof Error ? error.message : error}\nusage: ${command} [--through <days>] [--top-up <tokens>]`,
		)
		process.exit(2)
	}
}
