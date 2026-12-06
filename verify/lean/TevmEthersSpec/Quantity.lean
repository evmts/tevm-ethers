/-
  TevmEthersSpec.Quantity

  Executable model of the Ethereum JSON-RPC `QUANTITY` encoding: `0x` followed by
  the shortest lower-case hexadecimal representation, with zero written `0x0`.

  `TevmProvider._send` forwards payloads and responses without re-encoding, so the
  encoder in the Tevm node and the parser in ethers must agree with this model on
  every value. The differential oracle checks exactly that.
-/
namespace TevmEthersSpec
namespace Quantity

def hexChar : Nat → Char
  | 0 => '0' | 1 => '1' | 2 => '2' | 3 => '3'
  | 4 => '4' | 5 => '5' | 6 => '6' | 7 => '7'
  | 8 => '8' | 9 => '9' | 10 => 'a' | 11 => 'b'
  | 12 => 'c' | 13 => 'd' | 14 => 'e' | 15 => 'f'
  | _ => '?'

/-- Value of one hexadecimal digit. Both cases are accepted, as in ethers. -/
def charValue? : Char → Option Nat
  | '0' => some 0 | '1' => some 1 | '2' => some 2 | '3' => some 3
  | '4' => some 4 | '5' => some 5 | '6' => some 6 | '7' => some 7
  | '8' => some 8 | '9' => some 9
  | 'a' => some 10 | 'b' => some 11 | 'c' => some 12
  | 'd' => some 13 | 'e' => some 14 | 'f' => some 15
  | 'A' => some 10 | 'B' => some 11 | 'C' => some 12
  | 'D' => some 13 | 'E' => some 14 | 'F' => some 15
  | _ => none

/-- Base-16 digits, least significant first. Zero is the single digit `0`. -/
def toDigitsRev (n : Nat) : List Nat :=
  if n < 16 then [n] else (n % 16) :: toDigitsRev (n / 16)
decreasing_by omega

def ofDigitsRev : List Nat → Nat
  | [] => 0
  | d :: ds => d + 16 * ofDigitsRev ds

/-- `QUANTITY` encoding of `n` as characters. -/
def encodeChars (n : Nat) : List Char :=
  '0' :: 'x' :: (toDigitsRev n).reverse.map hexChar

/-- Parse hexadecimal digits, most significant first. -/
def parseAcc : List Char → Nat → Option Nat
  | [], acc => some acc
  | c :: cs, acc =>
    match charValue? c with
    | some v => parseAcc cs (acc * 16 + v)
    | none => none

/-- Lenient parser: `0x` followed by one or more hex digits of either case.
    Leading zeros are accepted, as `BigInt('0x00')` accepts them in ethers. -/
def decodeChars (cs : List Char) : Option Nat :=
  match cs with
  | p0 :: p1 :: ds => if p0 = '0' ∧ p1 = 'x' ∧ ds ≠ [] then parseAcc ds 0 else none
  | _ => none

/-- A string is canonical exactly when it is the encoding of the value it parses to. -/
def isCanonical (cs : List Char) : Bool :=
  match decodeChars cs with
  | some n => cs == encodeChars n
  | none => false

end Quantity
end TevmEthersSpec
