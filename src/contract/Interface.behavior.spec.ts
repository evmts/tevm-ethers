import { Indexed, Typed } from 'ethers'
import { expect, it } from 'vitest'
import { Interface } from '../index.js'

const owner = '0x0000000000000000000000000000000000001234'
const iface = new Interface([
	'constructor(address owner, uint8 limit)',
	'function read(uint256 index) view returns (address)',
	'function read(address owner) view returns (uint256)',
	'function deposit(bytes memo) payable',
	'function size() view returns (uint256 length)',
	'error Blocked(address owner)',
	'error Blocked(uint256 index, bytes reason)',
	'event Entry(address indexed owner, uint256 amount, bytes2 indexed tag, bool indexed active)',
])
const word = (digits: string) => `0x${digits.padStart(64, '0')}`
const topic = iface.getEvent('Entry')?.topicHash

it('requires an explicit choice when a bare method name is ambiguous', () => {
	expect(() => iface.getFunction('read')).toThrow(/ambiguous function/)
})

it('uses a typed address to select the address overload even for numeric-looking input', () => {
	expect(iface.getFunction('read', [Typed.address(owner)])?.format()).toBe('read(address)')
})

it('finds the canonical overload signature from a calldata selector', () => {
	const selector = iface.encodeFunctionData('read(uint256)', [0n]).slice(0, 10)
	expect(iface.getFunction(selector)?.format()).toBe('read(uint256)')
})

it('parses payable calldata without narrowing the attached value', () => {
	const data = iface.encodeFunctionData('deposit', ['0x0001'])
	const parsed = iface.parseTransaction({ data, value: 2n ** 80n })
	expect(parsed?.signature).toBe('deposit(bytes)')
	expect(parsed?.value).toBe(2n ** 80n)
	expect(parsed?.args.getValue('memo')).toBe('0x0001')
})

it('leaves calldata for an unknown selector unclassified', () => {
	expect(iface.parseTransaction({ data: '0xffffffff' })).toBeNull()
})

it('refuses to decode an address as a numeric index under the wrong overload', () => {
	const data = iface.encodeFunctionData('read(address)', [owner])
	expect(() => iface.decodeFunctionData('read(uint256)', data)).toThrow(/signature does not match/)
})

it('encodes constructor arguments without a function selector', () => {
	expect(iface.encodeDeploy([owner, 255])).toBe(word('1234') + word('ff').slice(2))
})

it('rejects a deployment limit that would overflow the constructor field', () => {
	expect(() => iface.encodeDeploy([owner, 256])).toThrow(/out-of-bounds/)
})

it('looks up an output named length without shadowing the Result array length', () => {
	const result = iface.decodeFunctionResult('size', word('20'))
	expect(result.length).toBe(1)
	expect(result.getValue('length')).toBe(32n)
})

it('distinguishes overloaded custom errors and decodes their dynamic payload', () => {
	const error = iface.parseError(iface.encodeErrorResult('Blocked(uint256,bytes)', [5n, '0x00ff']))
	expect(error?.signature).toBe('Blocked(uint256,bytes)')
	expect(error?.args.toObject()).toEqual({ index: 5n, reason: '0x00ff' })
})

it('does not guess a custom error from an unknown revert selector', () => {
	expect(iface.parseError('0xffffffff')).toBeNull()
})

it('recognizes a Solidity panic without an explicit ABI declaration', () => {
	const error = iface.makeError(`0x4e487b71${word('11').slice(2)}`, {
		to: owner,
		data: iface.encodeFunctionData('size'),
	})
	expect(error).toMatchObject({
		code: 'CALL_EXCEPTION',
		revert: { name: 'Panic', signature: 'Panic(uint256)' },
	})
})

it('retains interior indexed wildcards and trims trailing ones', () => {
	expect(iface.encodeFilterTopics('Entry', [null, null, null, false])).toEqual([topic, null, null, word('0')])
	expect(iface.encodeFilterTopics('Entry', [owner, null, null, null])).toEqual([topic, word('1234')])
})

it('right-pads a fixed bytes event key independently of address padding', () => {
	expect(iface.encodeFilterTopics('Entry', [owner, null, '0x00ff'])).toEqual([
		topic,
		word('1234'),
		`0x00ff${'0'.repeat(60)}`,
	])
})

it('rejects filtering on a non-indexed amount even when the amount is zero', () => {
	expect(() => iface.encodeFilterTopics('Entry', [null, 0n])).toThrow(/non-indexed/)
})

it('checks filter arity before trimming extra wildcard arguments', () => {
	expect(() => iface.encodeFilterTopics('Entry', [null, null, null, null, null])).toThrow(/too many arguments/)
})

it('keeps disjunctive address filters together in one topic position', () => {
	const second = '0x0000000000000000000000000000000000005678'
	expect(iface.encodeFilterTopics('Entry', [[owner, second]])).toEqual([topic, [word('1234'), word('5678')]])
})

it('decodes anonymous logs starting with the first indexed field', () => {
	const anonymous = new Interface([
		{ type: 'event', name: 'Ping', anonymous: true, inputs: [{ type: 'address', name: 'who', indexed: true }] },
	])
	expect(anonymous.encodeFilterTopics('Ping', [owner])).toEqual([word('1234')])
	expect(anonymous.decodeEventLog('Ping', '0x', [word('1234')]).getValue('who')).toBe(owner)
})

it('marks missing topics as unavailable while still decoding non-indexed data', () => {
	const result = iface.decodeEventLog('Entry', word('2a'))
	expect(result.getValue('amount')).toBe(42n)
	expect(result.getValue('owner')).toBeInstanceOf(Indexed)
	expect(result.getValue('owner').hash).toBeNull()
})

it('refuses a mismatched signature topic before decoding an event body', () => {
	expect(() => iface.decodeEventLog('Entry', word('2a'), [word('1')])).toThrow(/topic mismatch/)
})

it('leaves logs from unrelated event signatures unparsed', () => {
	expect(iface.parseLog({ topics: [word('1')], data: '0x' })).toBeNull()
})
