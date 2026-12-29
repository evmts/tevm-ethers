/-
  TevmEthersSpec.SendFraming

  Executable model of the JSON-RPC path between ethers and a Tevm node:

  * `drain` and `toPayload` model the batch loop of ethers'
    `JsonRpcApiProvider.#scheduleDrain` (count limit only; with `batchMaxCount: 1`
    the byte-size limit is unreachable because the inner loop breaks first).
  * `frame` models `TevmProvider._send` in `src/TevmProvider.js`.
  * `demux` models how ethers routes a response back to its request:
    `result.filter((r) => r.id === payload.id)[0]`.
  * `stamp` models ethers' monotonically increasing `#nextId`.
-/
namespace TevmEthersSpec
namespace SendFraming

structure Request where
  id : Nat
  method : Nat
  deriving Repr, DecidableEq

structure Response where
  id : Nat
  isError : Bool
  value : Nat
  deriving Repr, DecidableEq

/-- The argument of `_send`: one payload object or an array of them. -/
inductive Payload where
  | single (r : Request)
  | batch (rs : List Request)
  deriving Repr, DecidableEq

/-- The two transport entry points `TevmProvider._send` calls: a Tevm node's, extended by
    `withDevAccounts`, which answers account requests with the id of the request.
    `send r = none` models `send` throwing (a handler exception). -/
structure Backend where
  send : Request → Option Response
  sendBulk : List Request → List Response

/-- `toJsonRpcError`: the error response `_send` synthesizes when `send` throws.
    It carries the id of the request that failed. -/
def thrown (r : Request) : Response := ⟨r.id, true, 0⟩

/-- An optional JSON data field is orthogonal to the framing model. A present
    field is a singleton, including when the JSON value is null. -/
def withErrorData {α : Type} (r : Request) (data : Option α) : Response × List α :=
  (thrown r, data.toList)

/-- The one response `_send` produces for a single payload:
    `try { await this.#transport.send(payload) } catch (reason) { toJsonRpcError(payload, reason) }`. -/
def answer (b : Backend) (r : Request) : Response :=
  match b.send r with
  | some x => x
  | none => thrown r

/-- `TevmProvider._send`: an array goes to `sendBulk`; anything else is sent alone
    and wrapped in a one-element array. -/
def frame (b : Backend) : Payload → List Response
  | .single r => [answer b r]
  | .batch rs => b.sendBulk rs

/-- ethers response routing: the first response whose id equals the request id. -/
def demux (resps : List Response) (id : Nat) : Option Response :=
  (resps.filter (fun r => r.id == id)).head?

inductive Outcome where
  | resolved (value : Nat)
  | rpcError (value : Nat)
  | missing
  deriving Repr, DecidableEq

/-- How ethers settles the request promise once `_send` returns. -/
def settle (resps : List Response) (id : Nat) : Outcome :=
  match demux resps id with
  | none => .missing
  | some r => if r.isError then .rpcError r.value else .resolved r.value

/-- ethers batch loop: take one queued payload, then keep taking until the batch
    holds `max` payloads or the queue is empty. Repeat until the queue is empty. -/
def drain {α : Type} (max : Nat) : List α → List (List α)
  | [] => []
  | x :: xs => (x :: xs.take (max - 1)) :: drain max (xs.drop (max - 1))
termination_by q => q.length
decreasing_by all_goals (simp <;> omega)

/-- ethers: `batch.length === 1 ? batch[0].payload : batch.map((p) => p.payload)`. -/
def toPayload : List Request → Payload
  | [r] => .single r
  | rs => .batch rs

/-- ethers `#nextId++`: consecutive ids starting at `next`. -/
def stamp (next : Nat) : List Nat → List Request
  | [] => []
  | m :: ms => ⟨next, m⟩ :: stamp (next + 1) ms

/-- The response ethers routes to request `r` after `_send` handled chunk `c`. -/
def deliver (b : Backend) (c : List Request) (r : Request) : Option Response :=
  demux (frame b (toPayload c)) r.id

/-- A backend that echoes the request id and method and answers batches in order. -/
def echo : Backend where
  send r := some ⟨r.id, false, r.method⟩
  sendBulk rs := rs.map (fun r => ⟨r.id, false, r.method⟩)

/-- A backend that answers batches in reverse order. JSON-RPC 2.0 allows any order. -/
def echoReversed : Backend where
  send r := some ⟨r.id, false, r.method⟩
  sendBulk rs := (rs.map (fun r => ⟨r.id, false, r.method⟩)).reverse

/-- A backend whose handler throws on every request. Its `sendBulk` reports each
    failure as an error entry, as the Tevm node's `requestBulkProcedure` does. -/
def failing : Backend where
  send _ := none
  sendBulk rs := rs.map thrown

end SendFraming
end TevmEthersSpec
