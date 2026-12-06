; theorem drain_batch_invariant_step
;
; Loop invariant, preservation: an inner-loop iteration either moves one payload into the batch or
; (size limit) puts it back and stops. The invariant survives both.
;
; Models (source span @ pin):
;   src/TevmProvider.js::constructor @ 6d58deb8515f8900
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   SendFraming.drain_chunk_bounds
;   SendFraming.drain_flatten
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_LIA)
; One pass of the inner batch loop in ethers `JsonRpcApiProvider.#scheduleDrain`.
(declare-const max Int)        ; this.#options.batchMaxCount
(declare-const q0 Int)         ; payloads queued when the outer iteration starts
(declare-const batch_len Int)  ; batch.length
(declare-const queued Int)     ; payloads.length
(define-fun inv ((b Int) (q Int)) Bool
  (and (<= 1 b) (<= b max) (<= 0 q) (= (+ b q) q0)))
(declare-const oversize Bool)    ; bytes.length > batchMaxSize after the push
(declare-const batch_len_next Int)
(declare-const queued_next Int)
(assert (<= 1 max))
(assert (inv batch_len queued))
(assert (> queued 0))
(assert (not (= batch_len max)))
(assert (= batch_len_next (ite oversize batch_len (+ batch_len 1))))
(assert (= queued_next (ite oversize queued (- queued 1))))
(assert (not (inv batch_len_next queued_next)))
(check-sat)
