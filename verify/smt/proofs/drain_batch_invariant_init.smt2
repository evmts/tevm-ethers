; theorem drain_batch_invariant_init
;
; Loop invariant, initialization: after `const batch = [payloads.shift()]` the batch holds one
; payload, at most `batchMaxCount`, and no payload is lost.
;
; Models (source span @ pin):
;   src/TevmProvider.js::constructor @ 6d58deb8515f8900
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   SendFraming.drain_chunk_bounds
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
(assert (<= 1 q0))
(assert (= batch_len 1))
(assert (= queued (- q0 1)))
(assert (not (inv batch_len queued)))
(check-sat)
