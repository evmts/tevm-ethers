; theorem log_topic_match_checks_every_position
;
; A returned log has every requested position, and a mismatch at any concrete position excludes it
; even after an earlier matching or wildcard topic.
;
; Models (source span @ pin):
;   src/TevmProvider.js::getLogs @ 85473d81dff54194
;   pnpm-lock.yaml::ethers @ e0242438605d0bdc
; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):
;   LogTopics.enough_topics
;   LogTopics.positional_match
;   LogTopics.undefined_matches_null
; Expected: unsat
; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.
(set-logic QF_LIA)
(declare-const rules Int)
(declare-const topics Int)
(declare-const wild0 Bool)
(declare-const hit0 Bool)
(declare-const wild1 Bool)
(declare-const hit1 Bool)
(declare-const wild2 Bool)
(declare-const hit2 Bool)
(declare-const wild3 Bool)
(declare-const hit3 Bool)
(define-fun accepted () Bool (and (=> (< 0 rules) (and (< 0 topics) (or wild0 hit0))) (=> (< 1 rules) (and (< 1 topics) (or wild1 hit1))) (=> (< 2 rules) (and (< 2 topics) (or wild2 hit2))) (=> (< 3 rules) (and (< 3 topics) (or wild3 hit3)))))
(declare-const i Int)
(assert (<= 0 topics 4))
(assert (<= 0 i))
(assert (< i rules))
(assert (<= rules 4))
(assert accepted)
(assert (not (and (<= rules topics) (ite (= i 0) (or wild0 hit0) (ite (= i 1) (or wild1 hit1) (ite (= i 2) (or wild2 hit2) (or wild3 hit3)))))))
(check-sat)
