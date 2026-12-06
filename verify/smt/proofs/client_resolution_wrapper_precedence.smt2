; theorem client_resolution_wrapper_precedence
;
; Once a `tevm` key exists, the wrapper's own `send`/`sendBulk` never change the decision: two
; wrappers around the same inner value are accepted or rejected together.
;
; Models (source span @ pin):
;   src/TevmProvider.js::resolveTevmNode @ e0dbbf263d7ad8b2
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   ClientResolution.wrapper_precedence
;   ClientResolution.wrapper_never_uses_client
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_UF)
; Observations `resolveTevmNode` makes of its argument.
(declare-const is_object_like Bool) ; typeof client is 'object' (non-null) or 'function'
(declare-const has_tevm Bool)       ; 'tevm' in client
(declare-const own_send Bool)       ; typeof client.send === 'function'
(declare-const own_bulk Bool)       ; typeof client.sendBulk === 'function'
(declare-const inner_send Bool)     ; typeof client.tevm.send === 'function'
(declare-const inner_bulk Bool)     ; typeof client.tevm.sendBulk === 'function'
; node = isObjectLike && 'tevm' in client ? client.tevm : client
(define-fun use_inner () Bool (and is_object_like has_tevm))
(define-fun node_send () Bool (ite use_inner inner_send own_send))
(define-fun node_bulk () Bool (ite use_inner inner_bulk own_bulk))
; The constructor proceeds unless `typeof node?.send !== 'function' || typeof node.sendBulk !== 'function'`.
(define-fun accepted () Bool (and node_send node_bulk))
; A second wrapper with different own members around the same `tevm` value.
(declare-const own_send_2 Bool)
(declare-const own_bulk_2 Bool)
(define-fun accepted_2 () Bool
  (and (ite use_inner inner_send own_send_2) (ite use_inner inner_bulk own_bulk_2)))
(assert is_object_like)
(assert has_tevm)
(assert (not (= accepted accepted_2)))
(check-sat)
