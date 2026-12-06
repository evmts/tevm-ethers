/-
  TevmEthersSpec.ClientResolution

  Executable model of `resolveTevmNode` in `src/TevmProvider.js`: the decision the
  `TevmProvider` constructor makes about which object receives JSON-RPC traffic.

  A JavaScript value is abstracted to exactly the observations the production code
  makes: whether it is an object or function, whether it carries a `tevm` key, and
  whether `send` / `sendBulk` are functions on the candidate.
-/
namespace TevmEthersSpec
namespace ClientResolution

/-- What `typeof x.send === 'function'` and `typeof x.sendBulk === 'function'` observe. -/
structure Transport where
  sendIsFn : Bool
  sendBulkIsFn : Bool
  deriving Repr, DecidableEq

/-- The constructor argument, as `resolveTevmNode` can distinguish it. -/
inductive Client where
  /-- `null`, `undefined`, numbers, strings, bigints, symbols, booleans. -/
  | primitive (truthy : Bool)
  /-- An object or function without a `tevm` key. -/
  | direct (own : Transport)
  /-- An object or function with a `tevm` key. `inner = none` means the `tevm`
      value is nullish or a primitive, which exposes no transport. -/
  | wrapper (inner : Option Transport) (own : Transport)
  deriving Repr, DecidableEq

inductive Decision where
  | useClient
  | useInner
  | reject
  deriving Repr, DecidableEq

/-- Both transport entry points are functions. -/
def Transport.usable (t : Transport) : Bool := t.sendIsFn && t.sendBulkIsFn

/-- `isObjectLike` in `resolveTevmNode`. -/
def Client.isObjectLike : Client → Bool
  | .primitive _ => false
  | .direct _ => true
  | .wrapper _ _ => true

/-- Whether production evaluates `'tevm' in client` (guarded by `isObjectLike`). -/
def evaluatesIn (c : Client) : Bool := c.isObjectLike

/-- Whether the pre-fix constructor evaluated `'tevm' in client`: `client && ('tevm' in client ...)`. -/
def legacyEvaluatesIn : Client → Bool
  | .primitive truthy => truthy
  | .direct _ => true
  | .wrapper _ _ => true

/-- `resolveTevmNode`: which object becomes `provider.tevm`, or a `TypeError`. -/
def resolve : Client → Decision
  | .primitive _ => .reject
  | .direct own => if own.usable then .useClient else .reject
  | .wrapper (some inner) _ => if inner.usable then .useInner else .reject
  | .wrapper none _ => .reject

/-- The transport that receives traffic after an accepting decision. -/
def selected : Client → Option Transport
  | .primitive _ => none
  | .direct own => if own.usable then some own else none
  | .wrapper (some inner) _ => if inner.usable then some inner else none
  | .wrapper none _ => none

def Decision.toString : Decision → String
  | .useClient => "client"
  | .useInner => "inner"
  | .reject => "reject"

end ClientResolution
end TevmEthersSpec
