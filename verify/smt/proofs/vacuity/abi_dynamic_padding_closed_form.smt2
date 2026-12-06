; vacuity check for abi_dynamic_padding_closed_form
;
; ethers' conditional right-padding of dynamic payloads equals `(len + 31) & ~31`: it never
; truncates, adds fewer than 32 bytes, and always lands on a 32-byte boundary.
;
; Models (source span @ pin):
;   src/contract/Contract.js::Contract @ 8bf46b6346daa5b9
;   src/contract/Contract.js::Interface @ 4dc4eb7aab1a5235
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   AbiWord.padLen_bounds
;   AbiWord.ethersPadLen_eq
; Expected: sat
; Only the hypotheses are asserted; `sat` means they are consistent.
(set-logic QF_BV)
; Byte length of a dynamic `bytes` / `string` payload. JavaScript array lengths are below 2^53.
(declare-const len (_ BitVec 64))
; ethers `Writer.writeBytes`: paddingOffset = bytes.length % WordSize; pad with Padding.slice(paddingOffset).
(define-fun off () (_ BitVec 64) (bvurem len #x0000000000000020))
(define-fun padded () (_ BitVec 64) (ite (= off #x0000000000000000) len (bvadd len (bvsub #x0000000000000020 off))))
(assert (bvult len #x0020000000000000))
(check-sat)
