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

/-- A second transport normalization cannot trim the concrete prefix further. -/
theorem concrete_idempotent (rs : List Rule) :
    concrete (concrete rs) = concrete rs := by
  induction rs with
  | nil => rfl
  | cons r rs ih =>
    cases r <;> simp [concrete, ih]

/-- Forwarding concrete filters without copying them is safe. -/
theorem concrete_unchanged (rs : List Rule) (h : [] ∉ rs) :
    concrete rs = rs := by
  induction rs with
  | nil => rfl
  | cons r rs ih =>
    have head : r ≠ [] := by
      intro he
      apply h
      simp [he]
    have tail : [] ∉ rs := fun hm => h (List.mem_cons_of_mem r hm)
    simp [concrete, head, ih tail]

/-- Suffix rules after a gap can never leak to the transport. -/
theorem concrete_before_gap (pre post : List Rule) :
    concrete (pre ++ ([] :: post)) = concrete pre := by
  induction pre with
  | nil => rfl
  | cons r rs ih => simp [concrete, ih]

/-- Extra constraints may only remove candidate logs. -/
theorem accepts_prefix (pre post : List Rule) (xs : List Nat)
    (h : accepts (pre ++ post) xs = true) : accepts pre xs = true := by
  induction pre generalizing xs with
  | nil => rfl
  | cons r rs ih =>
    cases xs with
    | nil => simp [accepts] at h
    | cons x xs =>
      obtain ⟨head, tail⟩ := (positional_match r (rs ++ post) x xs).mp h
      exact (positional_match r rs x xs).mpr ⟨head, ih xs tail⟩

/-- Appending alternatives to a non-wildcard position cannot lose a match. -/
theorem widen_nonempty (a : Nat) (rest more : Rule) (rs : List Rule) (xs : List Nat)
    (h : accepts ((a :: rest) :: rs) xs = true) :
    accepts ((a :: (rest ++ more)) :: rs) xs = true := by
  cases xs with
  | nil => simp [accepts] at h
  | cons x xs =>
    obtain ⟨head, tail⟩ := (positional_match _ _ _ _).mp h
    apply (positional_match _ _ _ _).mpr
    refine ⟨Or.inr ?_, tail⟩
    have member : x ∈ a :: rest := head.resolve_left (by simp)
    exact List.mem_append_left more member

/-- Replacing a position with a wildcard preserves positive matches. -/
theorem relax_head (r : Rule) (rs : List Rule) (xs : List Nat)
    (h : accepts (r :: rs) xs = true) : accepts ([] :: rs) xs = true := by
  cases xs with
  | nil => simp [accepts] at h
  | cons x xs =>
    rw [wildcard_keeps_suffix]
    exact ((positional_match r rs x xs).mp h).2

#audit_proof concrete_idempotent
#audit_proof concrete_unchanged
#audit_proof concrete_before_gap
#audit_proof accepts_prefix
#audit_proof widen_nonempty
#audit_proof relax_head
#audit_proof accepts_ignores_extra_topics
#audit_proof wildcard_keeps_suffix
#audit_proof undefined_matches_null
#audit_proof positional_match
#audit_proof enough_topics
#audit_proof prefix_complete
#audit_proof filter_exact
end TevmEthersVerify.LogTopics
