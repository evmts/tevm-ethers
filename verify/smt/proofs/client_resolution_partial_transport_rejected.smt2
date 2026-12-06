; theorem client_resolution_partial_transport_rejected
;
; A candidate missing either entry point is rejected, so `_send` can never call an undefined
; `send` or `sendBulk`.
;
; Models (source span @ pin):
;   src/TevmProvider.js::resolveTevmNode @ e0dbbf263d7ad8b2
;   src/TevmProvider.js::_send @ cdf6ef2b58581a78
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   ClientResolution.partial_transport_rejected
;   ClientResolution.reject_iff_none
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
(assert (=> (not is_object_like) (not has_tevm)))
(assert (=> (not is_object_like) (and (not own_send) (not own_bulk))))
(assert (or (not node_send) (not node_bulk)))
(assert (not (not accepted)))
(check-sat)
