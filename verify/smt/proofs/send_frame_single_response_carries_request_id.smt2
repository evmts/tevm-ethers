; theorem send_frame_single_response_carries_request_id
;
; Single payload: `_send` returns `[await this.tevm.send(payload)]`, or `[toJsonRpcError(payload,
; reason)]` when the handler throws. Either way the one response carries the request id, so ethers
; finds it; a thrown exception always settles the request as an error and never as a result.
;
; Models (source span @ pin):
;   src/TevmProvider.js::_send @ cdf6ef2b58581a78
;   src/TevmProvider.js::toJsonRpcError @ 61ebef72208132cb
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
;   pnpm-lock.yaml::@tevm/actions @ bec85b1c64dc39f8
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   SendFraming.answer_id
;   SendFraming.thrown_preserves_data
;   SendFraming.demux_single
;   SendFraming.thrown_send_settles_as_error
;   SendFraming.provider_delivers_exact_response
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_LIA)
(declare-const req_id Int)        ; payload.id
(declare-const threw Bool)        ; this.tevm.send(payload) threw
(declare-const backend_id Int)    ; id of the response the backend returned
(declare-const backend_error Bool) ; 'error' in the backend's response
; try { [await send(payload)] } catch (reason) { [toJsonRpcError(payload, reason)] }
(define-fun resp_id () Int (ite threw req_id backend_id))
(define-fun resp_error () Bool (ite threw true backend_error))
; ethers: result.filter((r) => r.id === payload.id)[0] on the one-element array.
(define-fun found () Bool (= resp_id req_id))
(assert (=> (not threw) (= backend_id req_id)))
(assert (not (and found (=> threw resp_error) (=> (not threw) (= resp_error backend_error)))))
(check-sat)
