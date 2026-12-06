# Rules

Uphill writes these rules from each metric's `description`. Write code that meets them. `uphill` scores each metric against its target, and `uphill --compare HEAD --compact` lists what a change made worse.

## Verification & Fuzzing

Lean 4 and SMT-LIB2 proofs about the adapter boundaries, their source pins, and fuzz properties.

- Never commit sorry, admit, axiom, native_decide, or implemented_by in verify/lean/**/*.lean; close every proof in the kernel.
- End every theorem in verify/lean/TevmEthersVerify/ with a matching `#audit_proof` line.
- Add a Lean 4 theorem in verify/lean/TevmEthersVerify/ for every new decision or wire-format rule in src/. At least 100.
- Add an SMT-LIB2 theorem to verify/smt/run_smt_suite.py for every new bit-precise or bounded invariant. At least 30.
- After changing a pinned function in src/ or a pinned dependency, re-review the Lean and SMT models, then run verify/smt/run_smt_suite.py --update-pins.
- Add a fast-check property or a Lean differential request kind for every new adapter behavior. At least 30.

## Safety Audit

SAFETY.md registry drift and the type-safety holes the audit tracks.

- Update the SAFETY.md registry row and its safety argument whenever a production scope gains or loses a cast, any, await, catch, throw, backend call, or export.
- Do not add `any` to production source; narrow with unknown and a runtime guard instead.
- Do not add type assertions to production source; each one must be argued in SAFETY.md.
- Never suppress the type checker or linter in production source under src/.
- Resolve TODO, FIXME, XXX, and HACK markers in production source instead of deferring work.

## Tests & Docs

Test presence beside each runtime module, documentation links, and CI wiring.

- Keep a deterministic spec file beside every runtime module in src/.
- Keep a fast-check fuzz spec beside every runtime module in src/.
- Fix broken relative links in root Markdown files.
- Keep .github/workflows/ci.yml, verify.yml, fuzz.yml, and uphill.yml in place; the README numbers depend on them.
