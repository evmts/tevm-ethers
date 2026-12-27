import TevmEthersSpec.LogTopics
import TevmEthersVerify.Audit

namespace TevmEthersVerify.LogTopics
open TevmEthersSpec.LogTopics

theorem wildcard_keeps_suffix (rs : List Rule) (x : Nat) (xs : List Nat) :
    accepts ([] :: rs) (x :: xs) = accepts rs xs := by
  simp [accepts]

theorem undefined_matches_null (rs : List Rule) (xs : List Nat) :
    concrete (normalize .absent :: rs) = [] ∧
    accepts (normalize .absent :: rs) xs = accepts (normalize .nullValue :: rs) xs := by
  constructor <;> rfl

theorem positional_match (r : Rule) (rs : List Rule) (x : Nat) (xs : List Nat) :
    accepts (r :: rs) (x :: xs) = true ↔
      (r = [] ∨ x ∈ r) ∧ accepts rs xs = true := by
  simp [accepts]

theorem enough_topics (rs : List Rule) (xs : List Nat) (ok : accepts rs xs = true) :
    rs.length ≤ xs.length := by
  induction rs generalizing xs with
  | nil => simp
  | cons r rs ih =>
    cases xs with
    | nil => simp [accepts] at ok
    | cons x xs => exact Nat.succ_le_succ (ih xs ((positional_match r rs x xs).mp ok).2)

theorem prefix_complete (rs : List Rule) (xs : List Nat) (ok : accepts rs xs = true) :
    accepts (concrete rs) xs = true := by
  induction rs generalizing xs with
  | nil => rfl
  | cons r rs ih =>
    cases xs with
    | nil => simp [accepts] at ok
    | cons x xs =>
      obtain ⟨head,tail⟩ := (positional_match r rs x xs).mp ok
      rw [concrete]
      split
      · rfl
      · exact (positional_match r (concrete rs) x xs).mpr ⟨head, ih xs tail⟩

-- Assuming a transport which returns all prefix matches, the second pass
-- produces exactly the full matches in input order.
theorem filter_exact (rs : List Rule) (logs : List (List Nat)) :
    (logs.filter (accepts (concrete rs))).filter (accepts rs) = logs.filter (accepts rs) := by
  induction logs with
  | nil => rfl
  | cons xs rest ih =>
    by_cases ok : accepts rs xs = true
    · simp [List.filter, ok, prefix_complete rs xs ok, ih]
    · by_cases pre : accepts (concrete rs) xs = true <;> simp [List.filter, ok, pre, ih]

/-- After every rule has a position, extra topics cannot change either verdict. -/
theorem accepts_ignores_extra_topics (rs : List Rule) (xs ys : List Nat)
    (hlen : rs.length ≤ xs.length) :
    accepts rs (xs ++ ys) = accepts rs xs := by
  induction rs generalizing xs with
  | nil => rfl
  | cons r rs ih =>
    cases xs with
    | nil => simp at hlen
    | cons x xs =>
      simp only [List.cons_append, accepts]
      rw [ih xs (Nat.le_of_succ_le_succ hlen)]

#audit_proof accepts_ignores_extra_topics
#audit_proof wildcard_keeps_suffix
#audit_proof undefined_matches_null
#audit_proof positional_match
#audit_proof enough_topics
#audit_proof prefix_complete
#audit_proof filter_exact
end TevmEthersVerify.LogTopics
