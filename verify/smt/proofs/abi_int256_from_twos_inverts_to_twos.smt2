; theorem abi_int256_from_twos_inverts_to_twos
;
; Round trip: decoding the word of any `int256` with ethers' `fromTwos` returns the original
; value.
;
; Models (source span @ pin):
;   src/contract/Contract.js::Contract @ 8bf46b6346daa5b9
;   src/contract/Contract.js::Interface @ 4dc4eb7aab1a5235
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   AbiWord.fromTwos_toTwos
;   AbiWord.toTwos_injective
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_BV)
; A JavaScript bigint, modeled in 512-bit two's complement so no intermediate value wraps.
(declare-const x (_ BitVec 512))
(define-fun mask () (_ BitVec 512) #x0000000000000000000000000000000000000000000000000000000000000000ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff) ; (1n << 256n) - 1n
(define-fun limit () (_ BitVec 512) #x00000000000000000000000000000000000000000000000000000000000000008000000000000000000000000000000000000000000000000000000000000000) ; 1n << 255n
; ethers `toTwos(x, 256)`.
(define-fun to_twos ((a (_ BitVec 512))) (_ BitVec 512)
  (ite (bvslt a #x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000) (bvadd (bvand (bvnot (bvneg a)) mask) #x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001) a))
; ethers `fromTwos(w, 256)`: `value >> (width - 1n)` is non-zero when the top bit is set.
(define-fun from_twos ((w (_ BitVec 512))) (_ BitVec 512)
  (ite (not (= (bvlshr w #x000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ff) #x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000))
       (bvneg (bvadd (bvand (bvnot w) mask) #x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001))
       w))
(assert (bvsle (bvneg limit) x))
(assert (bvslt x limit))
(assert (not (= (from_twos (to_twos x)) x)))
(check-sat)
