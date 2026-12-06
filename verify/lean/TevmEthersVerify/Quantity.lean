/-
  TevmEthersVerify.Quantity

  Proofs about the JSON-RPC `QUANTITY` codec in `TevmEthersSpec.Quantity`, the wire
  format `TevmProvider._send` forwards between the Tevm node and ethers unchanged.
-/
import TevmEthersSpec.Quantity
import TevmEthersVerify.Audit

namespace TevmEthersVerify
namespace Quantity

open TevmEthersSpec.Quantity

theorem charValue_hexChar (d : Nat) (h : d < 16) : charValue? (hexChar d) = some d := by
  match d, h with
  | 0, _ => rfl | 1, _ => rfl | 2, _ => rfl | 3, _ => rfl
  | 4, _ => rfl | 5, _ => rfl | 6, _ => rfl | 7, _ => rfl
  | 8, _ => rfl | 9, _ => rfl | 10, _ => rfl | 11, _ => rfl
  | 12, _ => rfl | 13, _ => rfl | 14, _ => rfl | 15, _ => rfl
  | n + 16, h => omega

theorem toDigitsRev_ne_nil (n : Nat) : toDigitsRev n ≠ [] := by
  fun_induction toDigitsRev n <;> simp

theorem toDigitsRev_length_pos (n : Nat) : 0 < (toDigitsRev n).length := by
  fun_induction toDigitsRev n <;> simp

/-- Every digit is a hexadecimal digit. -/
theorem toDigitsRev_lt (n : Nat) : ∀ d ∈ toDigitsRev n, d < 16 := by
  fun_induction toDigitsRev n with
  | case1 n h =>
    intro d hd
    have hdn : d = n := by simpa using hd
    omega
  | case2 n h ih =>
    intro d hd
    cases List.mem_cons.mp hd with
    | inl hd => omega
    | inr hd => exact ih d hd

/-- The digits denote the number. -/
theorem ofDigitsRev_toDigitsRev (n : Nat) : ofDigitsRev (toDigitsRev n) = n := by
  fun_induction toDigitsRev n with
  | case1 n h => simp [ofDigitsRev]
  | case2 n h ih =>
    simp only [ofDigitsRev, ih]
    omega

theorem parseAcc_map_hexChar :
    ∀ (ds : List Nat) (acc : Nat), (∀ d ∈ ds, d < 16) →
      parseAcc (ds.map hexChar) acc = some (ds.foldl (fun a d => a * 16 + d) acc)
  | [], _, _ => rfl
  | d :: ds, acc, h => by
    have hd : d < 16 := h d (by simp)
    simp only [List.map_cons, parseAcc, charValue_hexChar d hd, List.foldl_cons]
    exact parseAcc_map_hexChar ds (acc * 16 + d) (fun x hx => h x (by simp [hx]))

theorem foldl_reverse_eq (l : List Nat) :
    l.reverse.foldl (fun a d => a * 16 + d) 0 = ofDigitsRev l := by
  induction l with
  | nil => rfl
  | cons d ds ih =>
    simp only [List.reverse_cons, List.foldl_append, List.foldl_cons, List.foldl_nil, ih,
      ofDigitsRev]
    omega

theorem decodeChars_prefixed (ds : List Char) (h : ds ≠ []) :
    decodeChars ('0' :: 'x' :: ds) = parseAcc ds 0 := by
  simp [decodeChars, h]

/-- Round trip: parsing an encoded quantity returns the encoded number. -/
theorem decode_encode (n : Nat) : decodeChars (encodeChars n) = some n := by
  have hne : (toDigitsRev n).reverse.map hexChar ≠ [] := by
    simp [toDigitsRev_ne_nil]
  have hparse : parseAcc ((toDigitsRev n).reverse.map hexChar) 0 = some n := by
    rw [parseAcc_map_hexChar _ 0 (fun d hd => toDigitsRev_lt n d (List.mem_reverse.mp hd)),
      foldl_reverse_eq, ofDigitsRev_toDigitsRev]
  unfold encodeChars
  rw [decodeChars_prefixed _ hne]
  exact hparse

/-- Distinct numbers never share an encoding. -/
theorem encodeChars_injective (a b : Nat) (h : encodeChars a = encodeChars b) : a = b := by
  have hd := congrArg decodeChars h
  rw [decode_encode, decode_encode] at hd
  exact Option.some.inj hd

/-- Encoder output is canonical. -/
theorem encode_isCanonical (n : Nat) : isCanonical (encodeChars n) = true := by
  simp [isCanonical, decode_encode]

/-- A canonical string is the encoding of the value it parses to, so two canonical
    strings with the same value are the same string. -/
theorem canonical_unique (a b : List Char) (n : Nat)
    (ha : isCanonical a = true) (hb : isCanonical b = true)
    (hda : decodeChars a = some n) (hdb : decodeChars b = some n) : a = b := by
  simp [isCanonical, hda] at ha
  simp [isCanonical, hdb] at hb
  rw [ha, hb]

/-- The digit count is sufficient: `n < 16 ^ digits`. -/
theorem lt_pow_length (n : Nat) : n < 16 ^ (toDigitsRev n).length := by
  fun_induction toDigitsRev n with
  | case1 n h => simpa using h
  | case2 n h ih =>
    simp only [List.length_cons, Nat.pow_succ]
    omega

/-- The digit count is minimal: no leading zero digit for a non-zero number. -/
theorem pow_length_pred_le (n : Nat) (hn : n ≠ 0) : 16 ^ ((toDigitsRev n).length - 1) ≤ n := by
  fun_induction toDigitsRev n with
  | case1 n h =>
    simp only [List.length_cons, List.length_nil, Nat.zero_add, Nat.sub_self, Nat.pow_zero]
    omega
  | case2 n h ih =>
    have hpos := toDigitsRev_length_pos (n / 16)
    obtain ⟨k, hk⟩ : ∃ k, (toDigitsRev (n / 16)).length = k + 1 :=
      ⟨(toDigitsRev (n / 16)).length - 1, by omega⟩
    have ih' := ih (by omega)
    simp only [List.length_cons, hk, Nat.add_sub_cancel, Nat.pow_succ] at ih' ⊢
    omega

/-- Zero is written with exactly one digit. -/
theorem encode_zero : encodeChars 0 = ['0', 'x', '0'] := by
  simp [encodeChars, toDigitsRev, hexChar]

#guard encodeChars 900 == "0x384".toList
#guard encodeChars 420 == "0x1a4".toList
#guard decodeChars "0x384".toList == some 900
#guard decodeChars "0x0384".toList == some 900
#guard decodeChars "0X384".toList == none
#guard decodeChars "0x".toList == none
#guard decodeChars "0x3g".toList == none
#guard isCanonical "0x0".toList
#guard !isCanonical "0x00".toList
#guard !isCanonical "0x1A4".toList

#audit_proof charValue_hexChar
#audit_proof toDigitsRev_ne_nil
#audit_proof toDigitsRev_length_pos
#audit_proof toDigitsRev_lt
#audit_proof ofDigitsRev_toDigitsRev
#audit_proof parseAcc_map_hexChar
#audit_proof foldl_reverse_eq
#audit_proof decodeChars_prefixed
#audit_proof decode_encode
#audit_proof encodeChars_injective
#audit_proof encode_isCanonical
#audit_proof canonical_unique
#audit_proof lt_pow_length
#audit_proof pow_length_pred_le
#audit_proof encode_zero

end Quantity
end TevmEthersVerify
