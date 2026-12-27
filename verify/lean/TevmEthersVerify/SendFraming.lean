/-
  TevmEthersVerify.SendFraming

  Proofs about `TevmProvider._send` (`src/TevmProvider.js`) composed with the ethers
  batch loop and response routing, over the executable model in
  `TevmEthersSpec.SendFraming`.
-/
import TevmEthersSpec.SendFraming
import TevmEthersVerify.Audit

namespace TevmEthersVerify
namespace SendFraming

open TevmEthersSpec.SendFraming

/-- Attaching data leaves routing intact, and the first field is exactly the
    supplied option. No field is synthesized for an absent value. -/
theorem thrown_preserves_data {α : Type} (r : Request) (data : Option α) :
    (withErrorData r data).1.id = r.id ∧
    (withErrorData r data).1.isError = true ∧
    (withErrorData r data).2.head? = data := by
  cases data <;> simp [withErrorData, thrown]

/-- Whenever the backend answers a request, the answer carries the request's own id.
    Nothing is assumed about requests whose handler throws. -/
def IdPreserving (b : Backend) : Prop := ∀ r x, b.send r = some x → x.id = r.id

/-- No two requests in the list share an id. -/
def UniqueIds (rs : List Request) : Prop := ∀ a ∈ rs, ∀ c ∈ rs, a.id = c.id → a = c

/-- `sendBulk` answers exactly the requests it was given, in any order. -/
def BulkFaithful (b : Backend) (rs : List Request) : Prop :=
  ∀ y, y ∈ b.sendBulk rs ↔ ∃ r ∈ rs, y = answer b r

/-! ### `_send` framing -/

/-- A duplicate response cannot replace the first matching answer. -/
theorem demux_first (r : Response) (tail : List Response) :
    demux (r :: tail) r.id = some r := by
  simp [demux]

/-- Interleaved responses belonging to other callers are transparent. -/
theorem demux_skip_foreign (pre tail : List Response) (id : Nat)
    (h : ∀ r ∈ pre, r.id ≠ id) : demux (pre ++ tail) id = demux tail id := by
  have empty : pre.filter (fun r => r.id == id) = [] := by
    apply List.filter_eq_nil_iff.mpr
    intro r hr
    simpa using h r hr
  simp [demux, empty]

/-- A returned error is delivered with its original payload, even when a
    later response for the same id would succeed. -/
theorem settle_first_error (id value : Nat) (tail : List Response) :
    settle (⟨id, true, value⟩ :: tail) id = .rpcError value := by
  simp [settle, demux]

/-- A wrong-id response to a singleton cannot settle the originating caller. -/
theorem misrouted_single (b : Backend) (r : Request) (x : Response)
    (sent : b.send r = some x) (foreign : x.id ≠ r.id) :
    settle (frame b (.single r)) r.id = .missing := by
  simp [settle, demux, frame, answer, sent, foreign]

/-- Splitting a queue does not change ids when the second queue resumes the counter. -/
theorem stamp_append (ms ns : List Nat) (next : Nat) :
    stamp next (ms ++ ns) = stamp next ms ++ stamp (next + ms.length) ns := by
  induction ms generalizing next with
  | nil => simp [stamp]
  | cons m ms ih =>
    simp only [List.cons_append, stamp, ih, List.length_cons]
    rw [show next + 1 + ms.length = next + (ms.length + 1) by omega]

#audit_proof demux_first
#audit_proof demux_skip_foreign
#audit_proof settle_first_error
#audit_proof misrouted_single
#audit_proof stamp_append

/-- A single payload always comes back as a one-element array, which is the shape
    ethers requires from `_send`. -/
theorem frame_single_length (b : Backend) (r : Request) :
    (frame b (.single r)).length = 1 := rfl

/-- A single payload never reaches `sendBulk`: the result depends on `send` alone. -/
theorem frame_single_ignores_bulk (send : Request → Option Response)
    (bulk₁ bulk₂ : List Request → List Response) (r : Request) :
    frame ⟨send, bulk₁⟩ (.single r) = frame ⟨send, bulk₂⟩ (.single r) := rfl

/-- An array payload is forwarded to `sendBulk` unchanged, including the empty array. -/
theorem frame_batch_is_bulk (b : Backend) (rs : List Request) :
    frame b (.batch rs) = b.sendBulk rs := rfl

/-- The response `_send` produces for a single payload always carries the request
    id: the backend preserves it when it answers, and `toJsonRpcError` copies it
    when the backend throws. -/
theorem answer_id (b : Backend) (hb : IdPreserving b) (r : Request) : (answer b r).id = r.id := by
  unfold answer
  cases h : b.send r with
  | none => rfl
  | some x => exact hb r x h

/-! ### Response routing -/

theorem demux_of_unique (resps : List Response) (id : Nat) (x : Response)
    (hx : x ∈ resps) (hid : x.id = id) (huniq : ∀ y ∈ resps, y.id = id → y = x) :
    demux resps id = some x := by
  unfold demux
  have hmem : x ∈ resps.filter (fun r => r.id == id) := by
    simp [List.mem_filter, hx, hid]
  cases hf : resps.filter (fun r => r.id == id) with
  | nil => rw [hf] at hmem; simp at hmem
  | cons y ys =>
    have hy : y ∈ resps.filter (fun r => r.id == id) := by rw [hf]; simp
    have hy' := List.mem_filter.mp hy
    have hyx : y = x := huniq y hy'.1 (by simpa using hy'.2)
    subst hyx
    rfl

/-- If no response carries the request id, ethers finds nothing and rejects the
    request ("missing response for request") instead of settling it with another
    request's result. -/
theorem demux_missing (resps : List Response) (id : Nat) (h : ∀ y ∈ resps, y.id ≠ id) :
    demux resps id = none := by
  unfold demux
  have hnil : resps.filter (fun r => r.id == id) = [] := by
    apply List.filter_eq_nil_iff.mpr
    intro y hy
    simpa using h y hy
  rw [hnil]
  rfl

theorem settle_missing (resps : List Response) (id : Nat) (h : ∀ y ∈ resps, y.id ≠ id) :
    settle resps id = .missing := by
  unfold settle
  rw [demux_missing resps id h]

/-- A response routed to a request always carries that request's id. -/
theorem demux_id (resps : List Response) (id : Nat) (x : Response)
    (h : demux resps id = some x) : x.id = id := by
  unfold demux at h
  cases hf : resps.filter (fun r => r.id == id) with
  | nil => rw [hf] at h; simp at h
  | cons y ys =>
    rw [hf] at h
    have hyx : y = x := by simpa using h
    have hy : y ∈ resps.filter (fun r => r.id == id) := by rw [hf]; simp
    have hy' := List.mem_filter.mp hy
    rw [← hyx]
    simpa using hy'.2

/-- Single payload: the request receives exactly the backend's answer to it. -/
theorem demux_single (b : Backend) (hb : IdPreserving b) (r : Request) :
    demux (frame b (.single r)) r.id = some (answer b r) := by
  apply demux_of_unique
  · simp [frame]
  · exact answer_id b hb r
  · intro y hy _
    simpa [frame] using hy

/-- Batch payload: with distinct ids and a faithful `sendBulk`, every request in the
    batch receives exactly the backend's answer to it, whatever the response order. -/
theorem demux_batch (b : Backend) (hb : IdPreserving b) (rs : List Request)
    (hu : UniqueIds rs) (hf : BulkFaithful b rs) (r : Request) (hr : r ∈ rs) :
    demux (frame b (.batch rs)) r.id = some (answer b r) := by
  apply demux_of_unique
  · exact (hf (answer b r)).mpr ⟨r, hr, rfl⟩
  · exact answer_id b hb r
  · intro y hy hid
    have hy' : y ∈ b.sendBulk rs := hy
    obtain ⟨r', hr', hyr⟩ := (hf y).mp hy'
    subst hyr
    have hidr : r'.id = r.id := by rw [← answer_id b hb r']; exact hid
    rw [hu r' hr' r hr hidr]

/-! ### ethers request ids -/

theorem stamp_ids_ge : ∀ (ms : List Nat) (next : Nat), ∀ r ∈ stamp next ms, next ≤ r.id
  | [], _, r, h => by simp [stamp] at h
  | m :: ms, next, r, h => by
    simp only [stamp, List.mem_cons] at h
    cases h with
    | inl h => rw [h]; exact Nat.le_refl next
    | inr h =>
      have hge := stamp_ids_ge ms (next + 1) r h
      omega

/-- ethers' incrementing id counter never issues the same id twice. -/
theorem stamp_unique : ∀ (ms : List Nat) (next : Nat), UniqueIds (stamp next ms)
  | [], _ => by
    intro a ha
    simp [stamp] at ha
  | m :: ms, next => by
    intro a ha c hc hid
    simp only [stamp, List.mem_cons] at ha hc
    cases ha with
    | inl ha =>
      cases hc with
      | inl hc => rw [ha, hc]
      | inr hc =>
        have hge := stamp_ids_ge ms (next + 1) c hc
        rw [ha] at hid
        have hid' : next = c.id := hid
        omega
    | inr ha =>
      cases hc with
      | inl hc =>
        have hge := stamp_ids_ge ms (next + 1) a ha
        rw [hc] at hid
        have hid' : a.id = next := hid
        omega
      | inr hc => exact stamp_unique ms (next + 1) a ha c hc hid

theorem stamp_length : ∀ (ms : List Nat) (next : Nat), (stamp next ms).length = ms.length
  | [], _ => rfl
  | _ :: ms, next => by simp [stamp, stamp_length ms (next + 1)]

/-! ### ethers batch loop -/

/-- Draining loses, duplicates, and reorders nothing. -/
theorem drain_flatten {α : Type} (max : Nat) (q : List α) : (drain max q).flatten = q := by
  fun_induction drain max q with
  | case1 => rfl
  | case2 x xs ih => simp [ih]

/-- Every batch is non-empty and holds at most `batchMaxCount` payloads. -/
theorem drain_chunk_bounds {α : Type} (max : Nat) (hmax : 0 < max) (q : List α) :
    ∀ c ∈ drain max q, 0 < c.length ∧ c.length ≤ max := by
  fun_induction drain max q with
  | case1 => intro c hc; simp at hc
  | case2 x xs ih =>
    intro c hc
    cases List.mem_cons.mp hc with
    | inl h =>
      rw [h]
      simp only [List.length_cons, List.length_take]
      omega
    | inr h => exact ih c h

/-- With `batchMaxCount: 1` every queued request is its own batch. -/
theorem drain_one {α : Type} (q : List α) : drain 1 q = q.map (fun x => [x]) := by
  fun_induction drain 1 q with
  | case1 => rfl
  | case2 x xs ih => simpa using ih

/-- One backend round trip per request. -/
theorem drain_one_length {α : Type} (q : List α) : (drain 1 q).length = q.length := by
  rw [drain_one]
  simp

/-- `TevmProvider` configures `batchMaxCount: 1`, so ethers hands `_send` a single
    payload every time and `sendBulk` is never reached through the provider API. -/
theorem tevm_never_batches (q : List Request) :
    ∀ c ∈ drain 1 q, ∃ r, toPayload c = .single r := by
  intro c hc
  rw [drain_one] at hc
  obtain ⟨r, _, hrc⟩ := List.mem_map.mp hc
  exact ⟨r, by rw [← hrc]; rfl⟩

/-! ### End to end -/

/-- Any chunk ethers may hand to `_send` routes every member request to exactly the
    backend's answer for it. Covers single payloads, batches, and direct `_send` calls. -/
theorem deliver_correct (b : Backend) (hb : IdPreserving b) (c : List Request)
    (hu : UniqueIds c) (hf : BulkFaithful b c) :
    ∀ r ∈ c, deliver b c r = some (answer b r) := by
  intro r hr
  match c, hu, hf, hr with
  | [], _, _, hr => simp at hr
  | [x], _, _, hr =>
    have hrx : r = x := by simpa using hr
    subst hrx
    exact demux_single b hb r
  | x :: y :: zs, hu, hf, hr => exact demux_batch b hb (x :: y :: zs) hu hf r hr

/-- The `TevmProvider` configuration: every queued request reaches the backend in
    its own `send` call and is settled with exactly the backend's answer to it.
    No assumption about `sendBulk` is needed. -/
theorem provider_delivers_exact_response (b : Backend) (hb : IdPreserving b)
    (q : List Request) :
    ∀ r ∈ q, ∃ c ∈ drain 1 q, r ∈ c ∧ deliver b c r = some (answer b r) := by
  intro r hr
  refine ⟨[r], ?_, by simp, demux_single b hb r⟩
  rw [drain_one]
  exact List.mem_map.mpr ⟨r, hr, rfl⟩

/-- A throwing handler rejects exactly the request that caused it, as a JSON-RPC
    error. No assumption about the backend is needed. -/
theorem thrown_send_settles_as_error (b : Backend) (r : Request) (h : b.send r = none) :
    settle (frame b (.single r)) r.id = .rpcError 0 := by
  simp [settle, demux, frame, answer, h, thrown]

/-- A throwing handler never settles any other request. -/
theorem thrown_send_isolated (b : Backend) (r : Request) (h : b.send r = none) (id : Nat)
    (hid : id ≠ r.id) : settle (frame b (.single r)) id = .missing := by
  apply settle_missing
  intro y hy
  have hyr : y = thrown r := by simpa [frame, answer, h] using hy
  rw [hyr]
  exact fun heq => hid heq.symm

/-! ### Non-vacuity: the hypotheses hold for concrete backends -/

theorem echo_idPreserving : IdPreserving echo := by
  intro r x h
  have hx : (⟨r.id, false, r.method⟩ : Response) = x := Option.some.inj h
  rw [← hx]

theorem echoReversed_idPreserving : IdPreserving echoReversed := by
  intro r x h
  have hx : (⟨r.id, false, r.method⟩ : Response) = x := Option.some.inj h
  rw [← hx]

/-- `IdPreserving` holds vacuously for a backend that always throws; the theorems
    above still deliver the synthesized error to the right request. -/
theorem failing_idPreserving : IdPreserving failing := by
  intro r x h
  cases h

theorem failing_delivers_error (q : List Request) :
    ∀ r ∈ q, ∃ c ∈ drain 1 q, r ∈ c ∧ deliver failing c r = some (thrown r) :=
  provider_delivers_exact_response failing failing_idPreserving q

theorem failing_bulkFaithful (rs : List Request) : BulkFaithful failing rs := by
  intro y
  constructor
  · intro hy
    obtain ⟨r, hr, hry⟩ := List.mem_map.mp hy
    exact ⟨r, hr, hry.symm⟩
  · rintro ⟨r, hr, hry⟩
    apply List.mem_map.mpr
    exact ⟨r, hr, hry.symm⟩

/-- Every stamped request in a failing batch settles with the synthesized handler error. -/
theorem failing_batch_settles_each_error (ms : List Nat) (next : Nat) :
    ∀ r ∈ stamp next ms,
      settle (frame failing (.batch (stamp next ms))) r.id = .rpcError 0 := by
  intro r hr
  have hroute := demux_batch failing failing_idPreserving (stamp next ms)
    (stamp_unique ms next) (failing_bulkFaithful (stamp next ms)) r hr
  unfold settle
  rw [hroute]
  rfl

theorem echo_bulkFaithful (rs : List Request) : BulkFaithful echo rs := by
  intro y
  constructor
  · intro hy
    obtain ⟨r, hr, hry⟩ := List.mem_map.mp hy
    exact ⟨r, hr, hry.symm⟩
  · intro ⟨r, hr, hry⟩
    exact List.mem_map.mpr ⟨r, hr, hry.symm⟩

theorem echoReversed_bulkFaithful (rs : List Request) : BulkFaithful echoReversed rs := by
  intro y
  constructor
  · intro hy
    obtain ⟨r, hr, hry⟩ := List.mem_map.mp (List.mem_reverse.mp hy)
    exact ⟨r, hr, hry.symm⟩
  · intro ⟨r, hr, hry⟩
    exact List.mem_reverse.mpr (List.mem_map.mpr ⟨r, hr, hry.symm⟩)

/-- A reversed three-request batch still routes each response to its request. -/
theorem reversed_batch_delivers (ms : List Nat) (next : Nat) :
    ∀ r ∈ stamp next ms,
      deliver echoReversed (stamp next ms) r = some (answer echoReversed r) :=
  deliver_correct echoReversed echoReversed_idPreserving (stamp next ms)
    (stamp_unique ms next) (echoReversed_bulkFaithful (stamp next ms))

#guard drain 1 [10, 20, 30] == [[10], [20], [30]]
#guard drain 2 [10, 20, 30] == [[10, 20], [30]]
#guard drain 100 [10, 20, 30] == [[10, 20, 30]]
#guard toPayload (stamp 7 [1]) == .single ⟨7, 1⟩
#guard settle (frame echoReversed (.batch (stamp 1 [5, 6, 7]))) 2 == .resolved 6
#guard settle (frame echo (.single ⟨4, 9⟩)) 5 == .missing
#guard settle (frame failing (.single ⟨4, 9⟩)) 4 == .rpcError 0
#guard settle (frame failing (.batch (stamp 1 [5, 6]))) 2 == .rpcError 0

#audit_proof thrown_preserves_data
#audit_proof frame_single_length
#audit_proof frame_single_ignores_bulk
#audit_proof frame_batch_is_bulk
#audit_proof answer_id
#audit_proof thrown_send_settles_as_error
#audit_proof thrown_send_isolated
#audit_proof failing_idPreserving
#audit_proof failing_delivers_error
#audit_proof failing_bulkFaithful
#audit_proof failing_batch_settles_each_error
#audit_proof demux_of_unique
#audit_proof demux_missing
#audit_proof settle_missing
#audit_proof demux_id
#audit_proof demux_single
#audit_proof demux_batch
#audit_proof stamp_ids_ge
#audit_proof stamp_unique
#audit_proof stamp_length
#audit_proof drain_flatten
#audit_proof drain_chunk_bounds
#audit_proof drain_one
#audit_proof drain_one_length
#audit_proof tevm_never_batches
#audit_proof deliver_correct
#audit_proof provider_delivers_exact_response
#audit_proof echo_idPreserving
#audit_proof echoReversed_idPreserving
#audit_proof echo_bulkFaithful
#audit_proof echoReversed_bulkFaithful
#audit_proof reversed_batch_delivers

end SendFraming
end TevmEthersVerify
