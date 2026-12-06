; theorem drain_batch_conservation_and_progress
;
; Under the invariant every outer iteration removes at least one payload from the queue
; (termination, no starvation) and accounts for every payload it removed (no loss).
;
; Models (source span @ pin):
;   src/TevmProvider.js::constructor @ 6d58deb8515f8900
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   SendFraming.drain_flatten
;   SendFraming.drain_one_length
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
(assert (<= 1 max))
(assert (inv batch_len queued))
(assert (not (and (< queued q0) (= (- q0 queued) batch_len))))
(check-sat)
