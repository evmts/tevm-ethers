/-
  TevmEthersSpec.AbiWord

  Executable model of the two ABI word rules the typed `Contract` / `Interface`
  exports expose unchanged from ethers: `int256` two's complement words and the
  32-byte padding of dynamic `bytes` / `string` payloads.

  `src/contract/Contract.js` re-exports the ethers classes without wrapping them,
  so these rules are the complete value-level behavior of the contract adapter.
-/
namespace TevmEthersSpec
namespace AbiWord

/-- `int256` range: `-2^255 ≤ x < 2^255`. -/
def inRange (x : Int) : Bool :=
  decide (-(2 : Int) ^ 255 ≤ x) && decide (x < (2 : Int) ^ 255)

/-- Two's complement word of `x`: `x mod 2^256`. -/
def toTwos (x : Int) : Nat := (x % (2 : Int) ^ 256).toNat

/-- ethers `toTwos(x, 256)`: negative values become `((~|x|) & mask) + 1`, which is
    `2^256 - |x|` for `|x| ≤ 2^255`; non-negative values pass through. -/
def ethersToTwos (x : Int) : Nat :=
  if x < 0 then (2 ^ 256 - 1 - (-x).toNat) + 1 else x.toNat

/-- ethers `fromTwos(w, 256)`: words with the top bit set are negative. -/
def fromTwos (w : Nat) : Int :=
  if w < 2 ^ 255 then (w : Int) else (w : Int) - (2 : Int) ^ 256

/-- Length of a dynamic payload after right-padding to a 32-byte boundary. -/
def padLen (n : Nat) : Nat := (n + 31) / 32 * 32

/-- ethers `Writer#writeBytes`: append `32 - (n % 32)` zero bytes unless aligned. -/
def ethersPadLen (n : Nat) : Nat :=
  if n % 32 = 0 then n else n + (32 - n % 32)

end AbiWord
end TevmEthersSpec
