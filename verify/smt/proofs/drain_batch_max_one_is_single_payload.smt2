; theorem drain_batch_max_one_is_single_payload
;
; `TevmProvider` passes `batchMaxCount: 1`. Under the invariant the batch then holds exactly one
; payload and the loop guard `batch.length === batchMaxCount` stops the loop before any push, so
; ethers hands `_send` a single payload object and never an array.
;
; Models (source span @ pin):
;   src/TevmProvider.js::constructor @ 6d58deb8515f8900
;   src/TevmProvider.js::_send @ cdf6ef2b58581a78
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   SendFraming.drain_one
;   SendFraming.tevm_never_batches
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
(assert (= max 1))
(assert (inv batch_len queued))
(assert (not (and (= batch_len 1) (= batch_len max))))
(check-sat)
