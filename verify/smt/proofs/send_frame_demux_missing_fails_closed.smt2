; theorem send_frame_demux_missing_fails_closed
;
; If the backend drops the response to a request, no other response matches its id, so ethers
; rejects with `missing response for request` instead of settling it with another request's
; result.
;
; Models (source span @ pin):
;   src/TevmProvider.js::_send @ cdf6ef2b58581a78
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   SendFraming.demux_missing
;   SendFraming.settle_missing
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_LIA)
; Requests in the payload handed to `_send`: ethers id and the backend's answer.
(declare-const id0 Int)
(declare-const val0 Int)
(declare-const id1 Int)
(declare-const val1 Int)
(declare-const id2 Int)
(declare-const val2 Int)
(declare-const id3 Int)
(declare-const val3 Int)
; Response j answers request p_j and preserves its id (JSON-RPC 2.0).
(declare-const p0 Int)
(declare-const p1 Int)
(declare-const p2 Int)
(define-fun rid0 () Int (ite (= p0 0) id0 (ite (= p0 1) id1 (ite (= p0 2) id2 id3))))
(define-fun rval0 () Int (ite (= p0 0) val0 (ite (= p0 1) val1 (ite (= p0 2) val2 val3))))
(define-fun rid1 () Int (ite (= p1 0) id0 (ite (= p1 1) id1 (ite (= p1 2) id2 id3))))
(define-fun rval1 () Int (ite (= p1 0) val0 (ite (= p1 1) val1 (ite (= p1 2) val2 val3))))
(define-fun rid2 () Int (ite (= p2 0) id0 (ite (= p2 1) id1 (ite (= p2 2) id2 id3))))
(define-fun rval2 () Int (ite (= p2 0) val0 (ite (= p2 1) val1 (ite (= p2 2) val2 val3))))
; The request whose promise ethers is settling.
(declare-const t Int)
(define-fun tid () Int (ite (= t 0) id0 (ite (= t 1) id1 (ite (= t 2) id2 id3))))
(define-fun tval () Int (ite (= t 0) val0 (ite (= t 1) val1 (ite (= t 2) val2 val3))))
; ethers: `result.filter((r) => r.id === payload.id)[0]`.
(define-fun found () Bool (or (= rid0 tid) (= rid1 tid) (= rid2 tid) false))
(define-fun selected () Int (ite (= rid0 tid) rval0 (ite (= rid1 tid) rval1 rval2)))
(assert (and (<= 0 t) (< t 4)))
(assert (and (<= 0 p0) (< p0 4)))
(assert (and (<= 0 p1) (< p1 4)))
(assert (and (<= 0 p2) (< p2 4)))
(assert (distinct id0 id1 id2 id3))
(assert (distinct p0 p1 p2))
(assert (not (= p0 t)))
(assert (not (= p1 t)))
(assert (not (= p2 t)))
(assert (not (not found)))
(check-sat)
