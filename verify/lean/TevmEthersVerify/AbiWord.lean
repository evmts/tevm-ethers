/-
  TevmEthersVerify.AbiWord

  Proofs about the `int256` word and dynamic-payload padding rules in
  `TevmEthersSpec.AbiWord`, the value-level behavior the typed `Contract` and
  `Interface` exports (`src/contract/Contract.js`) expose from ethers unchanged.
-/
import TevmEthersSpec.AbiWord
import TevmEthersVerify.Audit

namespace TevmEthersVerify
namespace AbiWord

open TevmEthersSpec.AbiWord

theorem inRange_iff (x : Int) :
    inRange x = true ↔ -(2 : Int) ^ 255 ≤ x ∧ x < (2 : Int) ^ 255 := by
  simp [inRange]

/-- Every word fits in 256 bits. -/
theorem toTwos_lt (x : Int) : toTwos x < 2 ^ 256 := by
  unfold toTwos
  omega

/-- ethers' branchy `toTwos` is `x mod 2^256` on the whole `int256` range. -/
theorem ethersToTwos_eq (x : Int) (h : inRange x = true) : ethersToTwos x = toTwos x := by
  have hr := (inRange_iff x).mp h
  unfold ethersToTwos toTwos
  split <;> omega

/-- Encoding then decoding an `int256` returns the original value. -/
theorem fromTwos_toTwos (x : Int) (h : inRange x = true) : fromTwos (toTwos x) = x := by
  have hr := (inRange_iff x).mp h
  unfold fromTwos toTwos
  split <;> omega

/-- Decoding then encoding a 256-bit word returns the original word. -/
theorem toTwos_fromTwos (w : Nat) (h : w < 2 ^ 256) : toTwos (fromTwos w) = w := by
  unfold fromTwos toTwos
  split <;> omega

/-- Every decoded word is a valid `int256`. -/
theorem fromTwos_inRange (w : Nat) (h : w < 2 ^ 256) : inRange (fromTwos w) = true := by
  rw [inRange_iff]
  unfold fromTwos
  split <;> omega

/-- Distinct `int256` values never share a word. -/
theorem toTwos_injective (x y : Int) (hx : inRange x = true) (hy : inRange y = true)
    (h : toTwos x = toTwos y) : x = y := by
  rw [← fromTwos_toTwos x hx, ← fromTwos_toTwos y hy, h]

/-- The sign is the top bit. -/
theorem toTwos_negative_iff (x : Int) (h : inRange x = true) : x < 0 ↔ 2 ^ 255 ≤ toTwos x := by
  have hr := (inRange_iff x).mp h
  unfold toTwos
  omega

/-- Padding never truncates, adds fewer than 32 bytes, and lands on a word boundary. -/
theorem padLen_bounds (n : Nat) : n ≤ padLen n ∧ padLen n < n + 32 ∧ padLen n % 32 = 0 := by
  unfold padLen
  omega

/-- ethers' conditional padding equals the closed form. -/
theorem ethersPadLen_eq (n : Nat) : ethersPadLen n = padLen n := by
  unfold ethersPadLen padLen
  split <;> omega

/-- Aligned payloads are not padded. -/
theorem padLen_aligned (n : Nat) (h : n % 32 = 0) : padLen n = n := by
  unfold padLen
  omega

#guard toTwos (-1) == 2 ^ 256 - 1
#guard toTwos (-(2 : Int) ^ 255) == 2 ^ 255
#guard fromTwos (2 ^ 256 - 1) == -1
#guard ethersToTwos (-(2 : Int) ^ 255) == 2 ^ 255
#guard padLen 0 == 0 && padLen 1 == 32 && padLen 32 == 32 && padLen 33 == 64
#guard inRange ((2 : Int) ^ 255 - 1) && !inRange ((2 : Int) ^ 255)

#audit_proof inRange_iff
#audit_proof toTwos_lt
#audit_proof ethersToTwos_eq
#audit_proof fromTwos_toTwos
#audit_proof toTwos_fromTwos
#audit_proof fromTwos_inRange
#audit_proof toTwos_injective
#audit_proof toTwos_negative_iff
#audit_proof padLen_bounds
#audit_proof ethersPadLen_eq
#audit_proof padLen_aligned

end AbiWord
end TevmEthersVerify
