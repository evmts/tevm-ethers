; theorem client_resolution_in_operator_guarded
;
; The `in` operator throws a TypeError on a non-object right-hand side. `resolveTevmNode`
; evaluates it only behind `isObjectLike &&`, so that error is unreachable.
;
; Models (source span @ pin):
;   src/TevmProvider.js::resolveTevmNode @ e0dbbf263d7ad8b2
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   ClientResolution.in_operator_guarded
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
; `isObjectLike && 'tevm' in client` short-circuits.
(define-fun in_evaluated () Bool is_object_like)
(define-fun in_throws () Bool (and in_evaluated (not is_object_like)))
(assert (not (not in_throws)))
(check-sat)
