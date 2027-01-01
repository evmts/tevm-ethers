import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'

const require = createRequire(import.meta.url)
const { Window } = require('happy-dom')
const { act, createElement } = require('react')
const ts = require('typescript')

// Match the site's JSX transform and extensionless TypeScript imports in node:test.
const components = new URL('../src/components/', import.meta.url)
const componentHooks = {
	resolve(specifier, context, nextResolve) {
		if (context.parentURL?.startsWith(components.href) && specifier === './installCommands') {
			return nextResolve('./installCommands.ts', context)
		}
		return nextResolve(specifier, context)
	},
	load(url, context, nextLoad) {
		if (!url.startsWith(components.href) || !url.endsWith('.tsx')) return nextLoad(url, context)
		const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
			fileName: new URL(url).pathname,
			compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
		})
		return { format: 'commonjs', source: outputText, shortCircuit: true }
	},
}

function loadComponents() {
	const hooks = registerHooks(componentHooks)
	try {
		return {
			...require('../src/components/ProviderComparison.tsx'),
			...require('../src/components/InstallCommand.tsx'),
			...require('../src/components/TypedContractDemo.tsx'),
		}
	} finally {
		hooks.deregister()
	}
}

export const { ProviderComparison, InstallCommand, TypedContractDemo } = loadComponents()
export { act }

export function render(t, Component) {
	const window = new Window()
	const container = window.document.body
	globalThis.window = window
	globalThis.document = window.document
	globalThis.IS_REACT_ACT_ENVIRONMENT = true
	const { createRoot } = require('react-dom/client')
	const root = createRoot(container)
	const unmount = () => act(() => root.unmount())
	t.after(async () => {
		unmount()
		delete globalThis.IS_REACT_ACT_ENVIRONMENT
		delete globalThis.document
		delete globalThis.window
		await window.happyDOM.close()
	})
	t.mock.timers.enable({ apis: ['setTimeout'] })
	act(() => root.render(createElement(Component)))
	return {
		container,
		window,
		unmount,
		advance: (ms) => act(() => t.mock.timers.tick(ms)),
	}
}
