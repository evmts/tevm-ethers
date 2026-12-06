---
"@tevm/ethers": patch
---

Report a request whose Tevm handler throws as a JSON-RPC error instead of a raw exception. `provider.send('eth_getBalance', [])` and other requests with invalid parameters now reject with an ethers error that carries `error.code`, `error.message`, and the request payload, exactly as the same request does inside a batch. Reject every primitive passed to `new TevmProvider(...)` with the documented `TypeError`; truthy primitives previously raised an engine-specific `in`-operator error.
