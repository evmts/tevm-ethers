import { Flow } from '@smthrs/flow'
import { Node } from '@smthrs/plan'
import { CiJob } from '@smthrs/sandbox'
import { Schema } from 'effect'

export default Flow.make('ci', {
	description: 'Check the pushed or proposed commit on Smithers.',
	capabilities: ['sandbox:job'],
	modelInvocable: false,
	payload: { run: Schema.String, repo: Schema.String, sha: Schema.String, ref: Schema.String },
	success: Schema.Record(Schema.String, CiJob.Result),
	body: (target) => {
		const check = (name: string, run: string) =>
			CiJob.make(name, {
				steps: [
					{ name: 'install', run: 'CI=true pnpm install --frozen-lockfile' },
					{ name: 'check', run },
				],
			}).call(target)
		return Node.all({
			test: check('test', 'CI=true pnpm run test'),
			lint: check('lint', 'CI=true pnpm run lint'),
			typecheck: check('typecheck', 'CI=true pnpm run typecheck'),
			build: check('build', 'CI=true pnpm run build'),
		})
	},
})
