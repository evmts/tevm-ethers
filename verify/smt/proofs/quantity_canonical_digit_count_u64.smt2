; theorem quantity_canonical_digit_count_u64
;
; QUANTITY wire format forwarded unchanged by `_send`: for every 64-bit value the digit count is
; sufficient (no bits above it), zero is one digit, and a non-zero value has a non-zero leading
; digit.
;
; Models (source span @ pin):
;   src/TevmProvider.js::_send @ cdf6ef2b58581a78
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
;   pnpm-lock.yaml::viem @ e09b20b7a72b7c37
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   Quantity.lt_pow_length
;   Quantity.pow_length_pred_le
;   Quantity.decode_encode
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_BV)
; A block number, nonce, gas value, or chain id as a 64-bit unsigned integer.
(declare-const v (_ BitVec 64))
; d = number of hex digits in the QUANTITY encoding: the highest non-zero nibble, or 1 for zero.
(define-fun d () (_ BitVec 64) (ite (not (= (bvlshr v #x000000000000003c) #x0000000000000000)) #x0000000000000010 (ite (not (= (bvlshr v #x0000000000000038) #x0000000000000000)) #x000000000000000f (ite (not (= (bvlshr v #x0000000000000034) #x0000000000000000)) #x000000000000000e (ite (not (= (bvlshr v #x0000000000000030) #x0000000000000000)) #x000000000000000d (ite (not (= (bvlshr v #x000000000000002c) #x0000000000000000)) #x000000000000000c (ite (not (= (bvlshr v #x0000000000000028) #x0000000000000000)) #x000000000000000b (ite (not (= (bvlshr v #x0000000000000024) #x0000000000000000)) #x000000000000000a (ite (not (= (bvlshr v #x0000000000000020) #x0000000000000000)) #x0000000000000009 (ite (not (= (bvlshr v #x000000000000001c) #x0000000000000000)) #x0000000000000008 (ite (not (= (bvlshr v #x0000000000000018) #x0000000000000000)) #x0000000000000007 (ite (not (= (bvlshr v #x0000000000000014) #x0000000000000000)) #x0000000000000006 (ite (not (= (bvlshr v #x0000000000000010) #x0000000000000000)) #x0000000000000005 (ite (not (= (bvlshr v #x000000000000000c) #x0000000000000000)) #x0000000000000004 (ite (not (= (bvlshr v #x0000000000000008) #x0000000000000000)) #x0000000000000003 (ite (not (= (bvlshr v #x0000000000000004) #x0000000000000000)) #x0000000000000002 #x0000000000000001))))))))))))))))
(define-fun shift_d () (_ BitVec 64) (bvmul #x0000000000000004 d))
(define-fun shift_top () (_ BitVec 64) (bvmul #x0000000000000004 (bvsub d #x0000000000000001)))
(define-fun top_nibble () (_ BitVec 64) (bvand (bvlshr v shift_top) #x000000000000000f))
(assert (not (and (= (bvlshr v shift_d) #x0000000000000000) (=> (= v #x0000000000000000) (= d #x0000000000000001)) (=> (not (= v #x0000000000000000)) (not (= top_nibble #x0000000000000000))))))
(check-sat)
