// Prints a slippage heat map: trade size across, liquidity shock down, one character per scenario.
import { performance } from 'node:perf_hooks'
import { createPoolProvider, DEPTH_SLOT, E18, pool, range } from './lib/fixture.js'
import { Sweep, sweepMethod } from './lib/sweep.js'

const { provider, contract } = await createPoolProvider()
const amounts = range(100n * E18, 40_000n * E18, 100)
const depths = range(20_000n, 1_000n, 100)
const start = performance.now()
const result = await sweepMethod(
	await Sweep.open(provider),
	contract,
	'quote',
	[0n],
	[
		{ address: pool, slot: DEPTH_SLOT, values: depths },
		{ arg: 'amountIn', values: amounts },
	],
)
const ms = performance.now() - start
const shades = ' .:-=+*%@'
for (let row = 0; row < 100; row += 5) {
	let line = ''
	for (let column = 0; column < 100; column += 2) {
		const cell = row * 100 + column
		if (result.status(cell) !== 'success') line += '#'
		else {
			const ideal = amounts[column] * 2_000n
			const lossBps = Number(((ideal - result.uint(cell)) * 10_000n) / ideal)
			line += shades[Math.min(shades.length - 1, Math.floor(lossBps / 150))]
		}
	}
	console.log(`${String(Number(depths[row]) / 100).padStart(6)}% |${line}|`)
}
console.log(
	`100 to 40,000 units left to right; darker = more slippage, # = reverts. ${result.cells} EVM runs in ${ms.toFixed(0)} ms.`,
)
provider.destroy()
