; theorem client_resolution_accept_implies_transport
;
; An accepted client is an object or function, and the object that becomes `provider.tevm`
; implements both `send` and `sendBulk`.
;
; Models (source span @ pin):
;   src/TevmProvider.js::resolveTevmNode @ e0dbbf263d7ad8b2
;   src/TevmProvider.js::constructor @ 6d58deb8515f8900
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   ClientResolution.accept_implies_usable
;   ClientResolution.primitive_rejected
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
(assert (not (=> accepted (and is_object_like (ite has_tevm (and inner_send inner_bulk) (and own_send own_bulk))))))
(check-sat)
