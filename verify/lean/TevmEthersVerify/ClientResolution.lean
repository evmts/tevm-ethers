/-
  TevmEthersVerify.ClientResolution

  Proofs about `resolveTevmNode` (`src/TevmProvider.js`), over the executable
  model in `TevmEthersSpec.ClientResolution`.
-/
import TevmEthersSpec.ClientResolution
import TevmEthersVerify.Audit

namespace TevmEthersVerify
namespace ClientResolution

open TevmEthersSpec.ClientResolution

/-- An accepted client always yields a transport with both `send` and `sendBulk`. -/
theorem accept_implies_usable (c : Client) (h : resolve c ≠ .reject) :
    ∃ t, selected c = some t ∧ t.usable = true := by
  cases c with
  | primitive truthy => simp [resolve] at h
  | direct own =>
    by_cases hu : own.usable = true
    · exact ⟨own, by simp [selected, hu], hu⟩
    · simp [resolve, hu] at h
  | wrapper inner own =>
    cases inner with
    | none => simp [resolve] at h
    | some inner =>
      by_cases hu : inner.usable = true
      · exact ⟨inner, by simp [selected, hu], hu⟩
      · simp [resolve, hu] at h

/-- Rejection and "no transport selected" coincide: the constructor never stores a
    transport it rejected, and never rejects one it would store. -/
theorem reject_iff_none (c : Client) : resolve c = .reject ↔ selected c = none := by
  cases c with
  | primitive truthy => simp [resolve, selected]
  | direct own => by_cases hu : own.usable = true <;> simp [resolve, selected, hu]
  | wrapper inner own =>
    cases inner with
    | none => simp [resolve, selected]
    | some inner => by_cases hu : inner.usable = true <;> simp [resolve, selected, hu]

/-- Every object exposing both entry points directly is accepted as itself. -/
theorem direct_complete (own : Transport) (h : own.usable = true) :
    resolve (.direct own) = .useClient := by
  simp [resolve, h]

/-- A transport missing either entry point is rejected. -/
theorem partial_transport_rejected (own : Transport)
    (h : own.sendIsFn = false ∨ own.sendBulkIsFn = false) :
    resolve (.direct own) = .reject := by
  cases own with
  | mk s b =>
    cases h with
    | inl h => simp at h; simp [resolve, Transport.usable, h]
    | inr h => simp at h; simp [resolve, Transport.usable, h]

/-- Wrapper precedence: once a `tevm` key exists, the wrapper's own `send` and
    `sendBulk` never influence the decision. -/
theorem wrapper_precedence (inner : Option Transport) (own₁ own₂ : Transport) :
    resolve (.wrapper inner own₁) = resolve (.wrapper inner own₂) := by
  cases inner <;> rfl

/-- There is no fallback from a wrapper to the wrapper itself. -/
theorem wrapper_never_uses_client (inner : Option Transport) (own : Transport) :
    resolve (.wrapper inner own) ≠ .useClient := by
  cases inner with
  | none => simp [resolve]
  | some inner => by_cases hu : inner.usable = true <;> simp [resolve, hu]

/-- Every primitive, truthy or not, is rejected. -/
theorem primitive_rejected (truthy : Bool) : resolve (.primitive truthy) = .reject := rfl

/-- The fixed constructor applies the `in` operator to objects and functions only,
    so the operator cannot raise its own `TypeError`. -/
theorem in_operator_guarded (c : Client) (h : evaluatesIn c = true) :
    c.isObjectLike = true := h

/-- The pre-fix constructor applied `in` to a truthy primitive (regression witness). -/
theorem legacy_in_operator_unguarded :
    ∃ c, legacyEvaluatesIn c = true ∧ c.isObjectLike = false :=
  ⟨.primitive true, rfl, rfl⟩

/-- On object-like clients the pre-fix and fixed constructors both evaluate `in`.
    This covers operator evaluation only: the pre-fix decision is not modeled, so
    nothing is claimed about `resolve`. -/
theorem fix_preserves_in_evaluation (c : Client) (h : c.isObjectLike = true) :
    legacyEvaluatesIn c = evaluatesIn c := by
  cases c with
  | primitive truthy => simp [Client.isObjectLike] at h
  | direct own => rfl
  | wrapper inner own => rfl

/-! ### Non-vacuity: every decision is reachable -/

theorem decision_useClient_reachable : resolve (.direct ⟨true, true⟩) = .useClient := rfl

theorem decision_useInner_reachable :
    resolve (.wrapper (some ⟨true, true⟩) ⟨false, false⟩) = .useInner := rfl

theorem decision_reject_reachable :
    resolve (.wrapper (some ⟨true, false⟩) ⟨true, true⟩) = .reject := rfl

#audit_proof accept_implies_usable
#audit_proof reject_iff_none
#audit_proof direct_complete
#audit_proof partial_transport_rejected
#audit_proof wrapper_precedence
#audit_proof wrapper_never_uses_client
#audit_proof primitive_rejected
#audit_proof in_operator_guarded
#audit_proof legacy_in_operator_unguarded
#audit_proof fix_preserves_in_evaluation
#audit_proof decision_useClient_reachable
#audit_proof decision_useInner_reachable
#audit_proof decision_reject_reachable

end ClientResolution
end TevmEthersVerify
