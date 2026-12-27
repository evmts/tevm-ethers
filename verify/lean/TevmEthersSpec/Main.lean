/-
  TevmEthersSpec.Main: `lake exe tevm-ethers-lean-ref`

  Line-oriented oracle over stdin/stdout. One request line yields exactly one
  response line. Tokens are separated by single spaces. A malformed request
  answers `ERR bad-request`.

    PING                      -> PONG
    Q <dec>                   -> QUANTITY encoding of the number
    P <text>                  -> decimal value, or `invalid`
    C <text>                  -> 1 when the text is a canonical QUANTITY, else 0
    R p <truthy>              -> decision for a primitive client
    R d <send> <bulk>         -> decision for an object without a `tevm` key
    R w n <send> <bulk>       -> decision for a wrapper whose `tevm` exposes no transport
    R w <isend> <ibulk> <send> <bulk>
                              -> decision for a wrapper around a transport
    D <max> <n>               -> comma-separated batch sizes for `n` queued requests, `-` if none
    X <target> <ids>          -> index of the response ethers selects, or `missing`;
                                 `<ids>` is comma-separated, `-` for an empty array
    G <rules> <topics>        -> concrete prefix length and match bit, separated by a colon
                                 rules use colon-separated positions, comma-separated alternatives,
                                 * for wildcard and - for no positions. Topics use the <ids> syntax.
    T <int>                   -> 64-digit int256 word, or `range`
    F <hex64>                 -> signed decimal value of an int256 word
    L <n>                     -> padded length of an `n`-byte dynamic payload
-/
import TevmEthersSpec.ClientResolution
import TevmEthersSpec.SendFraming
import TevmEthersSpec.Quantity
import TevmEthersSpec.AbiWord
import TevmEthersSpec.LogTopics

namespace TevmEthersSpec
namespace Oracle

def splitOn (sep : Char) : List Char → List (List Char)
  | [] => [[]]
  | c :: cs =>
    match splitOn sep cs with
    | [] => [[]]
    | head :: rest => if c = sep then [] :: head :: rest else (c :: head) :: rest

def digit? (c : Char) : Option Nat :=
  if '0' ≤ c ∧ c ≤ '9' then some (c.toNat - 48) else none

def natAcc : List Char → Nat → Option Nat
  | [], acc => some acc
  | c :: cs, acc =>
    match digit? c with
    | some v => natAcc cs (acc * 10 + v)
    | none => none

def nat? : List Char → Option Nat
  | [] => none
  | cs => natAcc cs 0

def int? : List Char → Option Int
  | '-' :: cs => (nat? cs).map (fun n => -(n : Int))
  | cs => (nat? cs).map (fun n => (n : Int))

def bool? : List Char → Option Bool
  | ['1'] => some true
  | ['0'] => some false
  | _ => none

def natList? (cs : List Char) : Option (List Nat) :=
  if cs = ['-'] then some [] else (splitOn ',' cs).mapM nat?

def rules? (cs : List Char) : Option (List LogTopics.Rule) :=
  if cs = ['-'] then some []
  else (splitOn ':' cs).mapM fun r =>
    if r = ['*'] then some [] else (splitOn ',' r).mapM nat?

def text (cs : List Char) : String := String.ofList cs

def joinNats (ns : List Nat) : String :=
  if ns.isEmpty then "-" else ",".intercalate (ns.map toString)

/-- Fixed-width 64-digit hexadecimal word. -/
def word64 (n : Nat) : String :=
  let digits := (Quantity.toDigitsRev n).reverse.map Quantity.hexChar
  text (List.replicate (64 - digits.length) '0' ++ digits)

def indexed : List Nat → Nat → List SendFraming.Response
  | [], _ => []
  | id :: ids, i => ⟨id, false, i⟩ :: indexed ids (i + 1)

def bad : String := "ERR bad-request"

def answer (tokens : List (List Char)) : String :=
  match tokens with
  | [['P', 'I', 'N', 'G']] => "PONG"
  | [['Q'], n] =>
    match nat? n with
    | some v => text (Quantity.encodeChars v)
    | none => bad
  | [['P'], s] =>
    match Quantity.decodeChars s with
    | some v => toString v
    | none => "invalid"
  | [['C'], s] => if Quantity.isCanonical s then "1" else "0"
  | [['R'], ['p'], t] =>
    match bool? t with
    | some truthy => (ClientResolution.resolve (.primitive truthy)).toString
    | none => bad
  | [['R'], ['d'], s, b] =>
    match bool? s, bool? b with
    | some s, some b => (ClientResolution.resolve (.direct ⟨s, b⟩)).toString
    | _, _ => bad
  | [['R'], ['w'], ['n'], s, b] =>
    match bool? s, bool? b with
    | some s, some b => (ClientResolution.resolve (.wrapper none ⟨s, b⟩)).toString
    | _, _ => bad
  | [['R'], ['w'], is, ib, s, b] =>
    match bool? is, bool? ib, bool? s, bool? b with
    | some is, some ib, some s, some b =>
      (ClientResolution.resolve (.wrapper (some ⟨is, ib⟩) ⟨s, b⟩)).toString
    | _, _, _, _ => bad
  | [['D'], max, n] =>
    match nat? max, nat? n with
    | some max, some n =>
      if max = 0 then bad
      else joinNats ((SendFraming.drain max (List.replicate n ())).map List.length)
    | _, _ => bad
  | [['X'], target, ids] =>
    match nat? target, natList? ids with
    | some target, some ids =>
      match SendFraming.settle (indexed ids 0) target with
      | .resolved i => toString i
      | .rpcError i => toString i
      | .missing => "missing"
    | _, _ => bad
  | [['G'], rules, topics] =>
    match rules? rules, natList? topics with
    | some rs, some xs =>
      toString (LogTopics.concrete rs).length ++ ":" ++ (if LogTopics.accepts rs xs then "1" else "0")
    | _, _ => bad
  | [['T'], x] =>
    match int? x with
    | some v => if AbiWord.inRange v then word64 (AbiWord.toTwos v) else "range"
    | none => bad
  | [['F'], w] =>
    if w.length = 64 then
      match Quantity.parseAcc w 0 with
      | some v => toString (AbiWord.fromTwos v)
      | none => bad
    else bad
  | [['L'], n] =>
    match nat? n with
    | some v => toString (AbiWord.padLen v)
    | none => bad
  | _ => bad

partial def loop (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then
    return
  let chars := line.toList.filter (fun c => c != '\n' && c != '\r')
  stdout.putStrLn (answer (splitOn ' ' chars))
  stdout.flush
  loop stdin stdout

end Oracle
end TevmEthersSpec

def main : IO Unit := do
  TevmEthersSpec.Oracle.loop (← IO.getStdin) (← IO.getStdout)
