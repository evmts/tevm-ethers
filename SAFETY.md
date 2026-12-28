# @tevm/ethers Safety Audit (`SAFETY.md`)

This document is the CI-enforced safety audit for `@tevm/ethers`. Every safety-relevant operation in production source (`src/`, excluding spec, fuzz, and bench files) is inventoried, argued, and tied to proof artifacts. [`scripts/check-safety-audit.py`](scripts/check-safety-audit.py) re-scans the source on every run and fails on any difference between the source and this file.

`@tevm/ethers` is a TypeScript/JavaScript package with no manual memory management, no FFI, and no `unsafe` blocks. The boundaries that matter here are different: untrusted values entering the constructor, calls crossing into the Tevm node, type assertions and `any` types that switch the checker off, exception handlers, suspension points, state mutation, and the public export surface.

## Executive Summary

<!-- SAFETY_AUDIT_SUMMARY_START -->
| Metric | Count |
| --- | ---: |
| Production source files scanned | **10** |
| Audited `(file, scope)` entries | **24** |
| Tracked safety-relevant operations | **83** |
| Scopes backed by `[FV]` | **9 / 24** |
| Scopes backed by `[FUZZ]` | **14 / 24** |
| Scopes backed by `[TEST]` | **24 / 24** |
| Scopes backed by `[ARG]` | **24 / 24** |
| `any` types | **5** |
| Type casts | **10** |
| Checker suppressions | **0** |
<!-- SAFETY_AUDIT_SUMMARY_END -->

The linter recomputes every row of this table from source and fails if a number differs.

The 9 scopes that run adapter code (`resolveTevmNode`, the six `TevmProvider` scopes, and the `Contract` and `Interface` exports) all carry `[FUZZ]` and `[TEST]` evidence. `[FV]` covers the 7 of them that make a decision or define a wire format, plus the two import lists whose dependencies are pinned. `createMemoryProvider` and `request` are straight-line delegation with nothing to prove beyond what their callees prove. The remaining scopes without `[FV]` are type declarations, type-only import lists, and re-export lists, which have no runtime behavior.

## 1. The 4-Tier Proof Hierarchy

Every registry entry carries tags from highest assurance to baseline.

1. **`[FV]` Formal verification.** Machine-checked, zero `sorry`, zero project axioms.
   - **Lean 4.35.0** ([`verify/lean/`](verify/lean/)): executable models in [`TevmEthersSpec/`](verify/lean/TevmEthersSpec/) and proofs in [`TevmEthersVerify/`](verify/lean/TevmEthersVerify/). Every theorem is closed by `#audit_proof`, which fails the build if the proof depends on anything beyond `propext`, `Classical.choice`, and `Quot.sound`.
   - **SMT-LIB2 with Z3** ([`verify/smt/`](verify/smt/)): one `.smt2` file per theorem, each expecting `unsat` for the negated claim, with a `sat` vacuity check for every theorem that has hypotheses. [`verify/smt/model_pins.json`](verify/smt/model_pins.json) hashes the exact source text of every modeled production function and the lockfile identity (version and tarball integrity) of every modeled dependency. Any change fails `run_smt_suite.py` until the models are re-reviewed.
2. **`[FUZZ]` Property, adversarial, and differential fuzzing.**
   - [`src/TevmProvider.fuzz.spec.ts`](src/TevmProvider.fuzz.spec.ts): client resolution against a reference model, request framing and response routing against recording and adversarial backends, single-versus-batch differential against a real Tevm node, QUANTITY round trips, stale-read detection, and malformed-request havoc.
   - [`src/contract/Contract.fuzz.spec.ts`](src/contract/Contract.fuzz.spec.ts): random ABI signatures and values encoded and decoded through the exported `Interface` and `Contract`, compared with viem.
   - [`test/differential/lean-oracle.mjs`](test/differential/lean-oracle.mjs): the Lean executable models answer the same questions as the real `TevmProvider`, ethers, and viem, and every answer must match.
3. **`[TEST]` Deterministic tests.** Unit and integration specs in `src/`, the packaged ESM/CommonJS e2e test in [`test/e2e/package.test.mjs`](test/e2e/package.test.mjs), type-level assertions in [`src/contract/Contract.spec.ts`](src/contract/Contract.spec.ts), and the parity gate of [`bench/stats.mjs`](bench/stats.mjs).
4. **`[ARG]` Structured English safety argument.** Mandatory for every entry: why the operations in that scope are safe, in terms a reviewer can check against the code.

## 2. Trust Boundaries

| Boundary | Where | What crosses | Invariant |
| --- | --- | --- | --- |
| Caller to provider | `resolveTevmNode`, `TevmProvider.constructor` | Any JavaScript value | Accepted if and only if the selected object has function-valued `send` and `sendBulk`; everything else throws one documented `TypeError` before any provider state exists. |
| Provider to Tevm node | `TevmProvider._send` | JSON-RPC 2.0 payloads and responses | Forwarded without re-encoding. A single payload always yields a one-element array whose response carries the request id, even when the node's handler throws. |
| ethers to provider | inherited `send`, `request`, `_perform` | Queued requests | `batchMaxCount: 1` gives one backend call per request; `cacheTimeout: -1` gives no cached reads; ethers routes each response by id and rejects a request whose response is missing. |
| Package to consumer | `src/index.js`, `src/index.ts` | Exports | Exactly `TevmProvider`, `Contract`, `Interface`, and types. `Contract` and `Interface` are the ethers classes themselves. |
| Dependencies | `ethers`, `viem`, `@tevm/*` | Modeled behavior | Tarball integrity of each modeled dependency is pinned; differential fuzzing re-checks the models against the installed code on every run. |

### Modeling assumptions

The proofs hold under these stated assumptions, each of which is exercised by a fuzzer rather than taken on faith:

- A primitive value exposes no function-valued `send` or `sendBulk` (true unless a built-in prototype is polluted).
- The Tevm node answers a request with that request's id (`IdPreserving`). The batch fuzzer checks this against a real node; the foreign-id fuzzer checks that ethers rejects when it does not hold.
- ethers issues distinct request ids (`stamp_unique` proves this for its incrementing counter; the framing fuzzer observes it).
- The ethers batch loop is modeled by count only. With `batchMaxCount: 1` the byte-size limit is unreachable because the loop exits before the first push.

## 3. Audit Findings and Remediations

This audit found and fixed two defects in production code. Both have regression tests, fuzz properties, and formal models.

| # | Severity | Location | Root cause | Fix | Regression proof |
| -: | --- | --- | --- | --- | --- |
| 1 | Medium | `TevmProvider._send` | A request sent alone whose Tevm handler throws (for example `eth_getBalance` with no parameters, or `eth_call` with no transaction object) rejected `provider.send` with the handler's raw exception, such as a bare `TypeError: Cannot destructure property 'data'`. The same request inside a batch came back as a JSON-RPC error object. `_send` documented that method-level failures are returned, not thrown, and the single path broke that contract: callers got an error with no `error.code` and no request payload. | The single path catches the exception and returns the JSON-RPC error the node itself produces for a failed batch entry, carrying the request id. | `[FV]` `verify/lean/TevmEthersVerify/SendFraming.lean` (`answer_id`, `thrown_send_settles_as_error`, `thrown_send_isolated`), `verify/smt/proofs/send_frame_single_response_carries_request_id.smt2`; `[FUZZ]` `src/TevmProvider.fuzz.spec.ts` (single-versus-batch differential found it); `[TEST]` `src/TevmProvider.spec.ts` |
| 2 | Low | `TevmProvider.constructor` | `client && ('tevm' in client ? ...)` applied the `in` operator to truthy primitives. `new TevmProvider('x')` raised the engine's `Cannot use 'in' operator` error instead of the documented `Expected a Tevm node ...` `TypeError`, and it did so after `super()` had already built provider state. | `resolveTevmNode` checks object-likeness before `in` and runs before `super()`. | `[FV]` `verify/lean/TevmEthersVerify/ClientResolution.lean` (`in_operator_guarded`, `legacy_in_operator_unguarded`), `verify/smt/proofs/client_resolution_in_operator_guarded.smt2`, `verify/smt/proofs/witness/client_resolution_legacy_in_operator_throws.smt2`; `[FUZZ]` `src/TevmProvider.fuzz.spec.ts`; `[TEST]` `src/TevmProvider.spec.ts` |

Finding 1 originates in `@tevm/actions`, whose `requestProcedure` lets handler exceptions escape for single requests while `requestBulkProcedure` converts them. The adapter fix makes `@tevm/ethers` correct regardless; the upstream inconsistency remains and is reproduced by `provider.tevm.send({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [] })`.

### Measured, not fixed

The benchmark shows that every request through the ethers provider API costs about one millisecond more than the same request sent straight to the node, because ethers drains its request queue from a `setTimeout` callback. This is a latency floor inherited from `JsonRpcApiProvider`, not a correctness defect, and removing it means overriding `send`, which would bypass the drain loop these proofs model. It is recorded in the README benchmark table.

## 4. Running the Audit

```sh
python3 scripts/check-safety-audit.py --stats      # verify this file against source, print coverage
python3 scripts/check-safety-audit.py --self-test  # linter regression tests
python3 scripts/check-safety-audit.py --dump-json  # raw scanner inventory
```

Adding one cast, `any`, `await`, `catch`, `throw`, backend call, or export to an audited scope changes its operation signature and fails the linter until the matching row below is updated with a new argument. Adding a new scope fails until a row exists. Removing a scope fails until its row is deleted.

## 5. Registry

<!-- SAFETY_AUDIT_REGISTRY_START -->

### 1. Provider adapter (`src/TevmProvider.js`)

| File | Scope | Ops | Proofs | Safety Argument |
| --- | --- | --- | --- | --- |
| `src/TevmProvider.js` | `<module>` | `import:3` | [FV] `verify/smt/model_pins.json`; [TEST] `src/TevmProvider.spec.ts`, `test/e2e/package.test.mjs`; [ARG] | Three value imports: `tevmActions`/`tevmSend` from `@tevm/decorators`, `createTevmNode` from `@tevm/node`, and `JsonRpcApiProvider` from `ethers`. Each is a declared dependency or peer dependency, and the exact tarball of every one is hashed in `model_pins.json`, so an upgrade that could change modeled behavior fails the suite until the models are re-reviewed. No import has side effects (`sideEffects: false`). |
| `src/TevmProvider.js` | `resolveTevmNode` | `any:2, cast:3, guard:5, new:1, throw:1` | [FV] `verify/lean/TevmEthersVerify/ClientResolution.lean`, `verify/smt/proofs/client_resolution_accept_implies_transport.smt2`, `verify/smt/proofs/client_resolution_wrapper_precedence.smt2`, `verify/smt/proofs/client_resolution_partial_transport_rejected.smt2`, `verify/smt/proofs/client_resolution_in_operator_guarded.smt2`; [FUZZ] `src/TevmProvider.fuzz.spec.ts`, `test/differential/lean-oracle.mjs`; [TEST] `src/TevmProvider.spec.ts`; [ARG] | The only place an untrusted constructor argument is inspected. Five guards: the two `typeof` checks plus the null check establish object-likeness before the single `in` operator runs, so `in` cannot raise its own `TypeError` on a primitive (the defect fixed in this audit). The two `typeof ... === 'function'` checks are the sole acceptance condition, so a value stored in `provider.tevm` always has callable `send` and `sendBulk`. The three casts are `any`/`object` views of a value that is `unknown` by signature and they are confined to this function; nothing escapes typed as `any`. The one `throw` constructs a `TypeError` with a fixed message and no caller-controlled interpolation. |
| `src/TevmProvider.js` | `TevmProvider` | `export:1, extends:1` | [FV] `verify/lean/TevmEthersVerify/SendFraming.lean`; [FUZZ] `src/TevmProvider.fuzz.spec.ts`; [TEST] `src/TevmProvider.spec.ts`, `test/e2e/package.test.mjs`; [ARG] | The single runtime class export. It extends ethers `JsonRpcApiProvider` and overrides only the `_send` hook that class requires subclasses to implement, plus an additive `request` method; no ethers internal is monkey-patched. Every inherited code path that reaches the backend goes through `_send`, which is the function the framing proofs model. |
| `src/TevmProvider.js` | `TevmProvider.createMemoryProvider` | `await:1, dep-call:3, member-call:3, new:1` | [FUZZ] `src/TevmProvider.fuzz.spec.ts`; [TEST] `src/TevmProvider.spec.ts`, `src/TevmProvider.transport.spec.ts`, `src/jsonRpcAutomining.spec.ts`, `test/e2e/package.test.mjs`, `bench/stats.mjs`; [ARG] | Creates the node with `createTevmNode(options)` and awaits `node.ready()` before the provider exists, so no request can reach a half-initialized EVM; a fork transport that cannot be reached rejects here and no provider is leaked. The node is then extended with `tevmActions()` and `tevmSend()`, which is exactly the shape `resolveTevmNode` accepts, so the `new TevmProvider` call cannot throw. Options are forwarded untouched; this function reads no environment and holds no state. |
| `src/TevmProvider.js` | `TevmProvider.constructor` | `self-call:2, this-write:1` | [FV] `verify/lean/TevmEthersVerify/ClientResolution.lean`, `verify/lean/TevmEthersVerify/SendFraming.lean`, `verify/smt/proofs/drain_batch_invariant_init.smt2`, `verify/smt/proofs/drain_batch_invariant_step.smt2`, `verify/smt/proofs/drain_batch_max_one_is_single_payload.smt2`, `verify/smt/proofs/drain_batch_conservation_and_progress.smt2`; [FUZZ] `src/TevmProvider.fuzz.spec.ts`, `test/differential/lean-oracle.mjs`; [TEST] `src/TevmProvider.spec.ts`; [ARG] | Validates the client with `resolveTevmNode` before `super(...)`, so a rejected client allocates no provider state and starts no timer. The one state write, `this.tevm = node`, happens exactly once and stores the validated transport; the field is never reassigned by this package. The `super` options are the safety configuration: `batchMaxCount: 1` makes ethers send every request as its own single payload (proved from the ethers drain loop), `cacheTimeout: -1` disables ethers' 250 ms response cache so a read after `provider.tevm.setAccount` is never stale, and `staticNetwork: true` means the chain id is fetched once. `this._start()` is called last, after the field is set, so the startup `eth_chainId` request sees a complete object. |
| `src/TevmProvider.js` | `TevmProvider.getLogs` | `await:1, guard:1, member-call:9` | [FV] `verify/lean/TevmEthersVerify/LogTopics.lean`, `verify/smt/proofs/log_topic_match_checks_every_position.smt2`; [FUZZ] `src/TevmProvider.fuzz.spec.ts`; [TEST] `test/e2e/package.test.mjs`, `src/TevmProvider.transport.spec.ts`; [ARG] | Treats null, undefined and sparse topic entries as wildcards. Passes ethers the concrete prefix up to the first wildcard. Rechecks each requested position against the returned candidates, including missing positions. Filtering preserves order and depends on the backend returning all matching candidates within its result limits. A backend rejection propagates. |
| `src/TevmProvider.js` | `TevmProvider.request` | `self-call:1` | [FUZZ] `src/TevmProvider.fuzz.spec.ts`; [TEST] `src/TevmProvider.spec.ts`, `bench/stats.mjs`; [ARG] | EIP-1193 entry point. Delegates to the inherited `send(method, params)` with `params` defaulting to `[]`, so it adds no second path to the backend and inherits every framing and routing guarantee of `_send`. It performs no validation of its own because ethers and the node already reject malformed requests, which the malformed-request fuzzer exercises. |
| `src/TevmProvider.js` | `TevmProvider._send` | `await:1, backend-call:2, cast:4, catch:1, guard:1` | [FV] `verify/lean/TevmEthersVerify/SendFraming.lean`, `verify/smt/proofs/send_frame_single_response_carries_request_id.smt2`, `verify/smt/proofs/send_frame_demux_permuted_batch.smt2`, `verify/smt/proofs/send_frame_demux_missing_fails_closed.smt2`, `verify/lean/TevmEthersVerify/Quantity.lean`, `verify/smt/proofs/quantity_canonical_digit_count_u64.smt2`; [FUZZ] `src/TevmProvider.fuzz.spec.ts`, `test/differential/lean-oracle.mjs`; [TEST] `src/TevmProvider.spec.ts`, `src/TevmProvider.transport.spec.ts`, `src/jsonRpcAutomining.spec.ts`, `bench/stats.mjs`; [ARG] | The only function that crosses into the Tevm node. `Array.isArray` selects between the two backend calls: an array goes to `sendBulk` unchanged and its result is returned unchanged; anything else goes to `send` and is wrapped in a one-element array, the shape ethers requires. The single `await` is on `send`; its `catch` converts a thrown handler exception into a JSON-RPC error that carries the request id (the second defect fixed in this audit), so the error is routed to the request that caused it and to no other. The handler does not swallow the failure: ethers rejects the caller's promise and can decode a revert from the preserved data field. The four casts only relabel ethers payload types as Tevm request types and back; both are the same JSON-RPC 2.0 objects and no field is added, removed, or re-encoded, which is why QUANTITY values reach ethers exactly as the node emitted them. |

### 2. Contract adapter runtime (`src/contract/Contract.js`)

| File | Scope | Ops | Proofs | Safety Argument |
| --- | --- | --- | --- | --- |
| `src/contract/Contract.js` | `<module>` | `import:1` | [FV] `verify/smt/model_pins.json`; [FUZZ] `src/contract/Contract.fuzz.spec.ts`; [TEST] `src/contract/Contract.spec.ts`, `test/e2e/package.test.mjs`; [ARG] | One import: the `Contract` and `Interface` classes from `ethers`. The ethers tarball is hashed in `model_pins.json`. The module defines no function and holds no state. |
| `src/contract/Contract.js` | `Interface` | `cast:2, export:1` | [FV] `verify/lean/TevmEthersVerify/AbiWord.lean`, `verify/smt/proofs/abi_int256_to_twos_is_truncation.smt2`, `verify/smt/proofs/abi_int256_from_twos_inverts_to_twos.smt2`, `verify/smt/proofs/abi_int256_to_twos_inverts_from_twos.smt2`, `verify/smt/proofs/abi_int256_sign_is_top_bit.smt2`, `verify/smt/proofs/abi_dynamic_padding_closed_form.smt2`; [FUZZ] `src/contract/Contract.fuzz.spec.ts`, `test/differential/lean-oracle.mjs`; [TEST] `src/contract/Contract.spec.ts`, `src/TevmProvider.spec.ts`, `test/e2e/package.test.mjs`, `bench/stats.mjs`; [ARG] | The export is the ethers `Interface` class itself; the two casts (`unknown`, then the typed constructor) change only its static type, and a test asserts object identity with `ethers.Interface`. There is therefore no adapter code that could mis-encode a value: ABI behavior is exactly ethers' behavior, which is checked against viem on random signatures and against the Lean word model. |
| `src/contract/Contract.js` | `Contract` | `cast:1, export:1` | [FV] `verify/lean/TevmEthersVerify/AbiWord.lean`, `verify/smt/proofs/abi_int256_to_twos_is_truncation.smt2`, `verify/smt/proofs/abi_int256_from_twos_inverts_to_twos.smt2`, `verify/smt/proofs/abi_dynamic_padding_closed_form.smt2`; [FUZZ] `src/contract/Contract.fuzz.spec.ts`; [TEST] `src/contract/Contract.spec.ts`, `src/jsonRpcAutomining.spec.ts`, `test/e2e/package.test.mjs`, `bench/stats.mjs`; [ARG] | The export is the ethers `Contract` class itself; the one cast narrows its constructor type, and a test asserts object identity with `ethers.Contract`. Passing a non-const ABI selects the untyped overload, so the cast never promises a method that ethers does not create at runtime from the same ABI. |

### 3. Contract adapter types (`src/contract/*.ts`, `*.d.ts`)

| File | Scope | Ops | Proofs | Safety Argument |
| --- | --- | --- | --- | --- |
| `src/contract/Contract.d.ts` | `<module>` | `import:3` | [TEST] `src/contract/Contract.spec.ts`; [ARG] | Type-only imports from `@tevm/utils` and `ethers`. A `.d.ts` file emits no JavaScript, so these imports cannot execute code. |
| `src/contract/Contract.d.ts` | `Interface` | `export:2` | [FUZZ] `src/contract/Contract.fuzz.spec.ts`; [TEST] `src/contract/Contract.spec.ts`; [ARG] | Exposes the ethers `Interface` instance type and constructor with the native static methods. Built consumers check both module formats in `test/e2e/public-types.mts` and `.cts`. The typed overload brands the instance with a `unique symbol` key that exists only in the type system, so it cannot collide with a runtime property; the second overload keeps the plain ethers signature for runtime ABIs. |
| `src/contract/Contract.d.ts` | `Contract` | `export:2` | [FUZZ] `src/contract/Contract.fuzz.spec.ts`; [TEST] `src/contract/Contract.spec.ts`; [ARG] | Exposes the ethers `Contract` instance type and constructor with the native static methods. Built consumers check both module formats in `test/e2e/public-types.mts` and `.cts`. The typed overload returns `TypesafeEthersContract<TAbi> & EthersContract`, an intersection, so every ethers member stays available and the typed members only narrow. Type-level tests assert the inferred argument and return types and that wrong argument types are compile errors. |
| `src/contract/BaseContractMethod.ts` | `<module>` | `import:2` | [TEST] `src/contract/Contract.spec.ts`; [ARG] | Type-only imports from `ethers` and a sibling type module. Nothing is emitted at runtime. |
| `src/contract/BaseContractMethod.ts` | `BaseContractMethod` | `any:3, export:1` | [TEST] `src/contract/Contract.spec.ts`; [ARG] | Type alias mirroring ethers' `BaseContractMethod`. The three `any` uses are the default type arguments (`ReadonlyArray<any>` twice and `any` for the return type), matching ethers' own defaults; they apply only when a caller names the type without arguments. Every use inside this package supplies concrete ABI-derived arguments, which the type-level tests pin. |
| `src/contract/ContractMethodArgs.ts` | `<module>` | `import:1` | [TEST] `src/contract/Contract.spec.ts`; [ARG] | One type-only import (`Overrides` from `ethers`). Nothing is emitted at runtime. |
| `src/contract/ContractMethodArgs.ts` | `ContractMethodArgs` | `export:1` | [FUZZ] `src/contract/Contract.fuzz.spec.ts`; [TEST] `src/contract/Contract.spec.ts`; [ARG] | Type alias: the ABI arguments, optionally followed by one ethers `Overrides` object. Both variants spread the input tuple to keep the method rest arguments mutable without widening any element. |
| `src/contract/TypesafeEthersContract.ts` | `<module>` | `import:3` | [TEST] `src/contract/Contract.spec.ts`; [ARG] | Type-only imports from `@tevm/utils`, `ethers`, and a sibling type module. Nothing is emitted at runtime. |
| `src/contract/TypesafeEthersContract.ts` | `TypesafeEthersContract` | `export:1` | [FUZZ] `src/contract/Contract.fuzz.spec.ts`; [TEST] `src/contract/Contract.spec.ts`, `src/jsonRpcAutomining.spec.ts`; [ARG] | Mapped type from a const ABI to typed methods and a typed `queryFilter`. The ABI input tuple stays intact when spread before optional overrides. Named event queries preserve `UndecodedEventLog` on failure. Decoded logs expose positional and named values, with indexed dynamic or aggregate fields represented as `Indexed`. Decoded arrays retain one readonly level per ABI dimension. Built declarations are checked in `test/e2e/public-types.mts` and `.cts`. Integer outputs map to `bigint` and tuple outputs to `Result & [...]`, matching what ethers returns at runtime. |

### 4. Entry points

| File | Scope | Ops | Proofs | Safety Argument |
| --- | --- | --- | --- | --- |
| `src/contract/index.js` | `<module>` | `reexport-all:1` | [TEST] `src/contract/Contract.spec.ts`, `test/e2e/package.test.mjs`; [ARG] | Re-exports `./Contract.js` wholesale. That module has exactly two exports, `Contract` and `Interface`, so the wildcard cannot leak an internal helper. |
| `src/contract/index.ts` | `<module>` | `export:1, reexport-all:3` | [TEST] `src/contract/Contract.spec.ts`, `test/e2e/package.test.mjs`; [ARG] | The type entry re-exports three helper modules and names the two classes and their constructor types explicitly so the private ABI brand stays internal. The e2e test imports the built package in both ESM and CommonJS form and uses the result. |
| `src/index.js` | `<module>` | `export:2` | [TEST] `test/e2e/package.test.mjs`, `src/TevmProvider.spec.ts`; [ARG] | Runtime entry point. Two named re-exports list the public surface explicitly: `Contract`, `Interface`, and `TevmProvider`. The module-private helpers `resolveTevmNode` and `toJsonRpcError` are not exported from `TevmProvider.js`, so they cannot be reached or replaced by consumers. |
| `src/index.ts` | `<module>` | `reexport-all:2` | [TEST] `test/e2e/package.test.mjs`, `src/contract/Contract.spec.ts`; [ARG] | Declaration builds use this barrel for the public contract types and the provider class. The built ESM and CommonJS fixtures check the type-only exports. |

<!-- SAFETY_AUDIT_REGISTRY_END -->
