; witness client_resolution_legacy_in_operator_throws
;
; Regression witness for the pre-fix constructor `client && ('tevm' in client ? ...)`: a truthy
; primitive reached the `in` operator and raised an engine-specific TypeError.
;
; Models (source span @ pin):
;   src/TevmProvider.js::resolveTevmNode @ e0dbbf263d7ad8b2
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   ClientResolution.legacy_in_operator_unguarded
; Expected: sat
; The hypotheses and the claim are asserted; `sat` exhibits a concrete instance.
(set-logic QF_UF)
(declare-const truthy Bool)        ; the legacy guard: `client && ...`
(declare-const is_object_like Bool)
(define-fun legacy_in_evaluated () Bool truthy)
(define-fun legacy_in_throws () Bool (and legacy_in_evaluated (not is_object_like)))
(assert legacy_in_throws)
(check-sat)
