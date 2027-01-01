#!/usr/bin/env python3
"""
@tevm/ethers standalone SMT-LIB2 verification suite.

Generates one self-contained, human-readable `.smt2` file per theorem into
`verify/smt/proofs/` and solves each with Z3.

Every theorem file asserts its hypotheses and the NEGATION of its claim, so the
expected answer is `unsat`: no counterexample exists. Every theorem with
hypotheses also gets a vacuity file in `proofs/vacuity/` that asserts only the
hypotheses; its expected answer is `sat`, which proves the hypotheses are not
contradictory. Witness files in `proofs/witness/` expect `sat`: each exhibits a
concrete counterexample that exists once a stated hypothesis is dropped, which
proves that hypothesis is load-bearing.

Replay any proof by hand:
    z3 verify/smt/proofs/send_frame_demux_permuted_batch.smt2

Model drift guard: the source text of every modeled production function and the
lockfile identity (version + tarball integrity) of every modeled dependency is
hashed and compared with `verify/smt/model_pins.json`. A changed span fails the
suite until a human re-reviews the models and runs `--update-pins`. A missing or
stale pin file also fails; only `--update-pins` writes it.

    python3 verify/smt/run_smt_suite.py              # regenerate proofs, check pins, solve
    python3 verify/smt/run_smt_suite.py --check      # CI: write nothing, fail on any drift
    python3 verify/smt/run_smt_suite.py --check-pins # pins and cross-references only
    python3 verify/smt/run_smt_suite.py --self-test  # prove the guards fail closed

Dependencies: Python 3 standard library and `z3` on PATH.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import dataclasses
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROOFS = HERE / "proofs"
PINS_FILE = HERE / "model_pins.json"
LEAN_VERIFY = "verify/lean/TevmEthersVerify"

PROVIDER = "src/TevmProvider.js"
CONTRACT = "src/contract/Contract.js"
LOCKFILE = "pnpm-lock.yaml"

# ---------------------------------------------------------------------------
# Source span extraction (read-only)
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class SourceRef:
    """A named production span (`path::name`) or a locked dependency (`pnpm-lock.yaml::pkg`)."""

    path: str
    name: str

    @property
    def key(self) -> str:
        return f"{self.path}::{self.name}"


def mask_js(text: str) -> str:
    """Replace comments and string contents with spaces, keeping every offset and newline."""
    out = list(text)
    i = 0
    n = len(text)

    def blank(a: int, b: int) -> None:
        for k in range(a, b):
            if out[k] != "\n":
                out[k] = " "

    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            j = text.find("\n", i)
            j = n if j < 0 else j
            blank(i, j)
            i = j
        elif c == "/" and nxt == "*":
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            blank(i, j)
            i = j
        elif c in "'\"`":
            j = i + 1
            while j < n and text[j] != c:
                j += 2 if text[j] == "\\" else 1
            blank(i + 1, min(j, n))
            i = j + 1
        else:
            i += 1
    return "".join(out)


def extract_js_span(text: str, name: str) -> Tuple[int, str]:
    """Return (1-based line, source text) of the declaration or class member `name`.

    The span starts at the declaration and ends at the first newline where every
    bracket opened since the start is closed again.
    """
    masked = mask_js(text)
    ident = re.escape(name)
    pattern = re.compile(
        r"^[ \t]*(?:export[ \t]+)?(?:const|let|function)[ \t]+" + ident + r"\b"
        r"|^[ \t]*(?:static[ \t]+)?(?:async[ \t]+)?" + ident + r"[ \t]*(?:=[^=]|\()",
        re.M,
    )
    m = pattern.search(masked)
    if not m:
        raise LookupError(f"span `{name}` not found (model is stale)")
    start = m.start()
    depth = 0
    i = start
    end = len(masked)
    while i < len(masked):
        c = masked[i]
        if c in "({[":
            depth += 1
        elif c in ")}]":
            depth -= 1
            if depth < 0:
                raise LookupError(f"span `{name}` has unbalanced brackets")
        elif c == "\n" and depth == 0:
            end = i
            break
        i += 1
    return text.count("\n", 0, start) + 1, text[start:end]


def extract_lock_identity(text: str, package: str) -> Tuple[int, str]:
    """Return (line, `pkg@version integrity`) for the version the root importer resolves."""
    quoted = re.escape(package)
    m = re.search(
        r"^      '?" + quoted + r"'?:\n        specifier: [^\n]*\n        version: ([^\s(]+)",
        text,
        re.M,
    )
    if not m:
        raise LookupError(f"dependency `{package}` not found in the root importer (model is stale)")
    version = m.group(1)
    entry = re.search(
        r"^  '?" + quoted + "@" + re.escape(version) + r"'?:\n    resolution: \{integrity: ([^}\s]+)",
        text,
        re.M,
    )
    if not entry:
        raise LookupError(f"dependency `{package}@{version}` has no integrity entry (model is stale)")
    line = text.count("\n", 0, entry.start()) + 1
    return line, f"{package}@{version} {entry.group(1)}"


def extract(ref: SourceRef, repo: Path) -> Tuple[int, str]:
    path = repo / ref.path
    if not path.is_file():
        raise LookupError(f"{ref.path}: file not found (model is stale)")
    text = path.read_text()
    try:
        if ref.path == LOCKFILE:
            return extract_lock_identity(text, ref.name)
        return extract_js_span(text, ref.name)
    except LookupError as exc:
        raise LookupError(f"{ref.path}: {exc}") from None


def span_hash(ref: SourceRef, repo: Path) -> str:
    _, body = extract(ref, repo)
    normalized = "\n".join(line.rstrip() for line in body.strip().splitlines())
    return hashlib.sha256(normalized.encode()).hexdigest()[:16]


RESOLVE = SourceRef(PROVIDER, "resolveTevmNode")
CREATE = SourceRef(PROVIDER, "createMemoryProvider")
CONSTRUCTOR = SourceRef(PROVIDER, "constructor")
REQUEST = SourceRef(PROVIDER, "request")
GET_LOGS = SourceRef(PROVIDER, "getLogs")
SEND = SourceRef(PROVIDER, "_send")
TO_ERROR = SourceRef(PROVIDER, "toJsonRpcError")
INTERFACE = SourceRef(CONTRACT, "Interface")
CONTRACT_CLASS = SourceRef(CONTRACT, "Contract")
DEP_ETHERS = SourceRef(LOCKFILE, "ethers")
DEP_DECORATORS = SourceRef(LOCKFILE, "@tevm/decorators")
DEP_NODE = SourceRef(LOCKFILE, "@tevm/node")
DEP_ACTIONS = SourceRef(LOCKFILE, "@tevm/actions")
DEP_VIEM = SourceRef(LOCKFILE, "viem")

# Every span a model depends on. Pinned even when no SMT theorem cites it, so the
# Lean models in verify/lean/ are covered by the same drift guard.
ALL_REFS: Tuple[SourceRef, ...] = (
    RESOLVE,
    CREATE,
    CONSTRUCTOR,
    REQUEST,
    GET_LOGS,
    SEND,
    TO_ERROR,
    INTERFACE,
    CONTRACT_CLASS,
    DEP_ETHERS,
    DEP_DECORATORS,
    DEP_NODE,
    DEP_ACTIONS,
    DEP_VIEM,
)

# ---------------------------------------------------------------------------
# Theorems
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Theorem:
    name: str
    logic: str
    doc: str
    refs: Tuple[SourceRef, ...]
    decls: str
    hyps: Tuple[str, ...]
    claim: str
    # `module.theorem` names in verify/lean/TevmEthersVerify proving the unbounded statement.
    lean: Tuple[str, ...] = ()
    # A witness asserts hypotheses and the claim itself and expects `sat`.
    witness: bool = False


def bv(value: int, width: int) -> str:
    value &= (1 << width) - 1
    return "#x" + format(value, "0" + str(width // 4) + "x")


def conj(terms: Sequence[str]) -> str:
    if not terms:
        return "true"
    if len(terms) == 1:
        return terms[0]
    return "(and " + " ".join(terms) + ")"


def ite_chain(index: str, values: Sequence[str]) -> str:
    """`values[index]` as nested ite; the last value is the default."""
    term = values[-1]
    for k in range(len(values) - 2, -1, -1):
        term = f"(ite (= {index} {k}) {values[k]} {term})"
    return term


RESOLUTION_DECLS = """\
; Observations `resolveTevmNode` makes of its argument.
(declare-const is_object_like Bool) ; typeof client is 'object' (non-null) or 'function'
(declare-const has_tevm Bool)       ; 'tevm' in client
(declare-const own_send Bool)       ; typeof client.send === 'function'
(declare-const own_bulk Bool)       ; typeof client.sendBulk === 'function'
(declare-const inner_send Bool)     ; typeof client.tevm.send === 'function'
(declare-const inner_bulk Bool)     ; typeof client.tevm.sendBulk === 'function'
; node = isObjectLike && 'tevm' in client ? client.tevm : client
(define-fun use_inner () Bool (and is_object_like has_tevm))
(define-fun node_send () Bool (ite use_inner inner_send own_send))
(define-fun node_bulk () Bool (ite use_inner inner_bulk own_bulk))
; The constructor proceeds unless `typeof node?.send !== 'function' || typeof node.sendBulk !== 'function'`.
(define-fun accepted () Bool (and node_send node_bulk))"""

# A primitive has no `tevm` key and exposes no function-valued `send`/`sendBulk`
# (true unless a built-in prototype is polluted, which is outside the model).
PRIMITIVE_HYPS = (
    "(=> (not is_object_like) (not has_tevm))",
    "(=> (not is_object_like) (and (not own_send) (not own_bulk)))",
)

DRAIN_DECLS = """\
; One pass of the inner batch loop in ethers `JsonRpcApiProvider.#scheduleDrain`.
(declare-const max Int)        ; this.#options.batchMaxCount
(declare-const q0 Int)         ; payloads queued when the outer iteration starts
(declare-const batch_len Int)  ; batch.length
(declare-const queued Int)     ; payloads.length
(define-fun inv ((b Int) (q Int)) Bool
  (and (<= 1 b) (<= b max) (<= 0 q) (= (+ b q) q0)))"""


def demux_decls(n_requests: int, n_responses: int, distinct_ids: bool, permutation: bool) -> Tuple[str, List[str]]:
    """Requests 0..n-1 with ids and backend answers; responses pick requests via `p_j`."""
    lines = ["; Requests in the payload handed to `_send`: ethers id and the backend's answer."]
    for i in range(n_requests):
        lines.append(f"(declare-const id{i} Int)")
        lines.append(f"(declare-const val{i} Int)")
    lines.append("; Response j answers request p_j and preserves its id (JSON-RPC 2.0).")
    for j in range(n_responses):
        lines.append(f"(declare-const p{j} Int)")
    for j in range(n_responses):
        lines.append(f"(define-fun rid{j} () Int {ite_chain(f'p{j}', [f'id{i}' for i in range(n_requests)])})")
        lines.append(f"(define-fun rval{j} () Int {ite_chain(f'p{j}', [f'val{i}' for i in range(n_requests)])})")
    lines.append("; The request whose promise ethers is settling.")
    lines.append("(declare-const t Int)")
    lines.append(f"(define-fun tid () Int {ite_chain('t', [f'id{i}' for i in range(n_requests)])})")
    lines.append(f"(define-fun tval () Int {ite_chain('t', [f'val{i}' for i in range(n_requests)])})")
    lines.append("; ethers: `result.filter((r) => r.id === payload.id)[0]`.")
    found = " ".join(f"(= rid{j} tid)" for j in range(n_responses))
    lines.append(f"(define-fun found () Bool (or {found} false))")
    selected = f"rval{n_responses - 1}"
    for j in range(n_responses - 2, -1, -1):
        selected = f"(ite (= rid{j} tid) rval{j} {selected})"
    lines.append(f"(define-fun selected () Int {selected})")
    hyps = [f"(and (<= 0 t) (< t {n_requests}))"]
    hyps += [f"(and (<= 0 p{j}) (< p{j} {n_requests}))" for j in range(n_responses)]
    if distinct_ids and n_requests > 1:
        hyps.append("(distinct " + " ".join(f"id{i}" for i in range(n_requests)) + ")")
    if permutation and n_responses > 1:
        hyps.append("(distinct " + " ".join(f"p{j}" for j in range(n_responses)) + ")")
    return "\n".join(lines), hyps


def digit_count_decls() -> str:
    """Hex digit count of a 64-bit value as the encoder computes it (no leading zeros)."""
    lines = [
        "; A block number, nonce, gas value, or chain id as a 64-bit unsigned integer.",
        "(declare-const v (_ BitVec 64))",
        "; d = number of hex digits in the QUANTITY encoding: the highest non-zero nibble, or 1 for zero.",
    ]
    term = bv(1, 64)
    for k in range(1, 16):
        term = f"(ite (not (= (bvlshr v {bv(4 * k, 64)}) {bv(0, 64)})) {bv(k + 1, 64)} {term})"
    lines.append(f"(define-fun d () (_ BitVec 64) {term})")
    lines.append(f"(define-fun shift_d () (_ BitVec 64) (bvmul {bv(4, 64)} d))")
    lines.append(f"(define-fun shift_top () (_ BitVec 64) (bvmul {bv(4, 64)} (bvsub d {bv(1, 64)})))")
    lines.append(f"(define-fun top_nibble () (_ BitVec 64) (bvand (bvlshr v shift_top) {bv(15, 64)}))")
    return "\n".join(lines)


W = 512
MASK256 = bv((1 << 256) - 1, W)
TWOS_DECLS = f"""\
; A JavaScript bigint, modeled in {W}-bit two's complement so no intermediate value wraps.
(declare-const x (_ BitVec {W}))
(define-fun mask () (_ BitVec {W}) {MASK256}) ; (1n << 256n) - 1n
(define-fun limit () (_ BitVec {W}) {bv(1 << 255, W)}) ; 1n << 255n
; ethers `toTwos(x, 256)`.
(define-fun to_twos ((a (_ BitVec {W}))) (_ BitVec {W})
  (ite (bvslt a {bv(0, W)}) (bvadd (bvand (bvnot (bvneg a)) mask) {bv(1, W)}) a))
; ethers `fromTwos(w, 256)`: `value >> (width - 1n)` is non-zero when the top bit is set.
(define-fun from_twos ((w (_ BitVec {W}))) (_ BitVec {W})
  (ite (not (= (bvlshr w {bv(255, W)}) {bv(0, W)}))
       (bvneg (bvadd (bvand (bvnot w) mask) {bv(1, W)}))
       w))"""
INT256_RANGE = (f"(bvsle (bvneg limit) x)", "(bvslt x limit)")

PAD_DECLS = f"""\
; Byte length of a dynamic `bytes` / `string` payload. JavaScript array lengths are below 2^53.
(declare-const len (_ BitVec 64))
; ethers `Writer.writeBytes`: paddingOffset = bytes.length % WordSize; pad with Padding.slice(paddingOffset).
(define-fun off () (_ BitVec 64) (bvurem len {bv(32, 64)}))
(define-fun padded () (_ BitVec 64) (ite (= off {bv(0, 64)}) len (bvadd len (bvsub {bv(32, 64)} off))))"""


def build_theorems() -> List[Theorem]:
    out: List[Theorem] = []

    # Four possible positions in an EVM log. hit_i means the normalized topic
    # occurs in the alternatives list at i. A wildcard still needs a position.
    topic_decls = ["(declare-const rules Int)", "(declare-const topics Int)"]
    conditions = []
    for i in range(4):
        topic_decls += [f"(declare-const wild{i} Bool)", f"(declare-const hit{i} Bool)"]
        conditions.append(f"(=> (< {i} rules) (and (< {i} topics) (or wild{i} hit{i})))")
    topic_decls.append(f"(define-fun accepted () Bool {conj(conditions)})")
    selected = ite_chain("i", [f"(or wild{j} hit{j})" for j in range(4)])
    out.append(
        Theorem(
            name="log_topic_match_checks_every_position",
            logic="QF_LIA",
            doc="A returned log has every requested position, and a mismatch at any concrete "
            "position excludes it even after an earlier matching or wildcard topic.",
            refs=(GET_LOGS, DEP_ETHERS),
            decls="\n".join(topic_decls + ["(declare-const i Int)"]),
            hyps=("(<= 0 topics 4)", "(<= 0 i)", "(< i rules)", "(<= rules 4)", "accepted"),
            claim=f"(and (<= rules topics) {selected})",
            lean=("LogTopics.enough_topics", "LogTopics.positional_match", "LogTopics.undefined_matches_null"),
        )
    )

    out.append(
        Theorem(
            name="client_resolution_accept_implies_transport",
            logic="QF_UF",
            doc="An accepted client is an object or function, and the object that becomes `provider.tevm` "
            "implements both `send` and `sendBulk`.",
            refs=(RESOLVE, CONSTRUCTOR),
            decls=RESOLUTION_DECLS,
            hyps=PRIMITIVE_HYPS,
            claim="(=> accepted (and is_object_like "
            "(ite has_tevm (and inner_send inner_bulk) (and own_send own_bulk))))",
            lean=("ClientResolution.accept_implies_usable", "ClientResolution.primitive_rejected"),
        )
    )
    out.append(
        Theorem(
            name="client_resolution_wrapper_precedence",
            logic="QF_UF",
            doc="Once a `tevm` key exists, the wrapper's own `send`/`sendBulk` never change the decision: "
            "two wrappers around the same inner value are accepted or rejected together.",
            refs=(RESOLVE,),
            decls=RESOLUTION_DECLS
            + "\n; A second wrapper with different own members around the same `tevm` value."
            + "\n(declare-const own_send_2 Bool)\n(declare-const own_bulk_2 Bool)"
            + "\n(define-fun accepted_2 () Bool"
            + "\n  (and (ite use_inner inner_send own_send_2) (ite use_inner inner_bulk own_bulk_2)))",
            hyps=("is_object_like", "has_tevm"),
            claim="(= accepted accepted_2)",
            lean=("ClientResolution.wrapper_precedence", "ClientResolution.wrapper_never_uses_client"),
        )
    )
    out.append(
        Theorem(
            name="client_resolution_partial_transport_rejected",
            logic="QF_UF",
            doc="A candidate missing either entry point is rejected, so `_send` can never call an undefined "
            "`send` or `sendBulk`.",
            refs=(RESOLVE, SEND),
            decls=RESOLUTION_DECLS,
            hyps=PRIMITIVE_HYPS + ("(or (not node_send) (not node_bulk))",),
            claim="(not accepted)",
            lean=("ClientResolution.partial_transport_rejected", "ClientResolution.reject_iff_none"),
        )
    )
    out.append(
        Theorem(
            name="client_resolution_in_operator_guarded",
            logic="QF_UF",
            doc="The `in` operator throws a TypeError on a non-object right-hand side. `resolveTevmNode` "
            "evaluates it only behind `isObjectLike &&`, so that error is unreachable.",
            refs=(RESOLVE,),
            decls=RESOLUTION_DECLS
            + "\n; `isObjectLike && 'tevm' in client` short-circuits."
            + "\n(define-fun in_evaluated () Bool is_object_like)"
            + "\n(define-fun in_throws () Bool (and in_evaluated (not is_object_like)))",
            hyps=(),
            claim="(not in_throws)",
            lean=("ClientResolution.in_operator_guarded",),
        )
    )
    out.append(
        Theorem(
            name="client_resolution_legacy_in_operator_throws",
            logic="QF_UF",
            doc="Regression witness for the pre-fix constructor `client && ('tevm' in client ? ...)`: a truthy "
            "primitive reached the `in` operator and raised an engine-specific TypeError.",
            refs=(RESOLVE,),
            decls="(declare-const truthy Bool)        ; the legacy guard: `client && ...`"
            "\n(declare-const is_object_like Bool)"
            "\n(define-fun legacy_in_evaluated () Bool truthy)"
            "\n(define-fun legacy_in_throws () Bool (and legacy_in_evaluated (not is_object_like)))",
            hyps=(),
            claim="legacy_in_throws",
            lean=("ClientResolution.legacy_in_operator_unguarded",),
            witness=True,
        )
    )

    out.append(
        Theorem(
            name="drain_batch_invariant_init",
            logic="QF_LIA",
            doc="Loop invariant, initialization: after `const batch = [payloads.shift()]` the batch holds one "
            "payload, at most `batchMaxCount`, and no payload is lost.",
            refs=(CONSTRUCTOR, DEP_ETHERS),
            decls=DRAIN_DECLS,
            hyps=("(<= 1 max)", "(<= 1 q0)", "(= batch_len 1)", "(= queued (- q0 1))"),
            claim="(inv batch_len queued)",
            lean=("SendFraming.drain_chunk_bounds",),
        )
    )
    out.append(
        Theorem(
            name="drain_batch_invariant_step",
            logic="QF_LIA",
            doc="Loop invariant, preservation: an inner-loop iteration either moves one payload into the batch "
            "or (size limit) puts it back and stops. The invariant survives both.",
            refs=(CONSTRUCTOR, DEP_ETHERS),
            decls=DRAIN_DECLS
            + "\n(declare-const oversize Bool)    ; bytes.length > batchMaxSize after the push"
            + "\n(declare-const batch_len_next Int)\n(declare-const queued_next Int)",
            hyps=(
                "(<= 1 max)",
                "(inv batch_len queued)",
                "(> queued 0)",
                "(not (= batch_len max))",
                "(= batch_len_next (ite oversize batch_len (+ batch_len 1)))",
                "(= queued_next (ite oversize queued (- queued 1)))",
            ),
            claim="(inv batch_len_next queued_next)",
            lean=("SendFraming.drain_chunk_bounds", "SendFraming.drain_flatten"),
        )
    )
    out.append(
        Theorem(
            name="drain_batch_max_one_is_single_payload",
            logic="QF_LIA",
            doc="`TevmProvider` passes `batchMaxCount: 1`. Under the invariant the batch then holds exactly one "
            "payload and the loop guard `batch.length === batchMaxCount` stops the loop before any push, so "
            "ethers hands `_send` a single payload object and never an array.",
            refs=(CONSTRUCTOR, SEND, DEP_ETHERS),
            decls=DRAIN_DECLS,
            hyps=("(= max 1)", "(inv batch_len queued)"),
            claim="(and (= batch_len 1) (= batch_len max))",
            lean=("SendFraming.drain_one", "SendFraming.tevm_never_batches"),
        )
    )
    out.append(
        Theorem(
            name="drain_batch_conservation_and_progress",
            logic="QF_LIA",
            doc="Under the invariant every outer iteration removes at least one payload from the queue "
            "(termination, no starvation) and accounts for every payload it removed (no loss).",
            refs=(CONSTRUCTOR, DEP_ETHERS),
            decls=DRAIN_DECLS,
            hyps=("(<= 1 max)", "(inv batch_len queued)"),
            claim="(and (< queued q0) (= (- q0 queued) batch_len))",
            lean=("SendFraming.drain_flatten", "SendFraming.drain_one_length"),
        )
    )

    out.append(
        Theorem(
            name="send_frame_single_response_carries_request_id",
            logic="QF_LIA",
            doc="Single payload: `_send` returns `[await transport.send(payload)]`, or `[toJsonRpcError(payload, "
            "reason)]` when the handler throws. Either way the one response carries the request id, so ethers "
            "finds it; a thrown exception always settles the request as an error and never as a result.",
            refs=(SEND, TO_ERROR, DEP_ETHERS, DEP_ACTIONS),
            decls="(declare-const req_id Int)        ; payload.id"
            "\n(declare-const threw Bool)        ; transport.send(payload) threw"
            "\n(declare-const backend_id Int)    ; id of the response the backend returned"
            "\n(declare-const backend_error Bool) ; 'error' in the backend's response"
            "\n; try { [await send(payload)] } catch (reason) { [toJsonRpcError(payload, reason)] }"
            "\n(define-fun resp_id () Int (ite threw req_id backend_id))"
            "\n(define-fun resp_error () Bool (ite threw true backend_error))"
            "\n; ethers: result.filter((r) => r.id === payload.id)[0] on the one-element array."
            "\n(define-fun found () Bool (= resp_id req_id))",
            hyps=("(=> (not threw) (= backend_id req_id))",),
            claim="(and found (=> threw resp_error) (=> (not threw) (= resp_error backend_error)))",
            lean=(
                "SendFraming.answer_id",
                "SendFraming.thrown_preserves_data",
                "SendFraming.demux_single",
                "SendFraming.thrown_send_settles_as_error",
                "SendFraming.provider_delivers_exact_response",
            ),
        )
    )
    decls, hyps = demux_decls(4, 4, True, True)
    out.append(
        Theorem(
            name="send_frame_demux_permuted_batch",
            logic="QF_LIA",
            doc="Batch payload of four requests with distinct ids: `_send` returns `sendBulk`'s array. For "
            "every permutation of the responses, ethers settles each request with the backend's answer to "
            "that request.",
            refs=(SEND, DEP_ETHERS, DEP_ACTIONS),
            decls=decls,
            hyps=tuple(hyps),
            claim="(and found (= selected tval))",
            lean=("SendFraming.demux_batch", "SendFraming.deliver_correct", "SendFraming.stamp_unique"),
        )
    )
    decls, hyps = demux_decls(4, 3, True, True)
    out.append(
        Theorem(
            name="send_frame_demux_missing_fails_closed",
            logic="QF_LIA",
            doc="If the backend drops the response to a request, no other response matches its id, so ethers "
            "rejects with `missing response for request` instead of settling it with another request's result.",
            refs=(SEND, DEP_ETHERS),
            decls=decls,
            hyps=tuple(hyps) + ("(not (= p0 t))", "(not (= p1 t))", "(not (= p2 t))"),
            claim="(not found)",
            lean=("SendFraming.demux_missing", "SendFraming.settle_missing"),
        )
    )
    decls, hyps = demux_decls(4, 4, False, True)
    out.append(
        Theorem(
            name="send_frame_duplicate_ids_misroute",
            logic="QF_LIA",
            doc="Witness that the distinct-id hypothesis is load-bearing: when two requests share an id, a "
            "permuted batch can settle a request with the other request's answer.",
            refs=(SEND, DEP_ETHERS),
            decls=decls,
            hyps=tuple(hyps),
            claim="(and found (not (= selected tval)))",
            lean=("SendFraming.stamp_unique",),
            witness=True,
        )
    )

    out.append(
        Theorem(
            name="quantity_canonical_digit_count_u64",
            logic="QF_BV",
            doc="QUANTITY wire format forwarded unchanged by `_send`: for every 64-bit value the digit count is "
            "sufficient (no bits above it), zero is one digit, and a non-zero value has a non-zero leading digit.",
            refs=(SEND, DEP_ETHERS, DEP_VIEM),
            decls=digit_count_decls(),
            hyps=(),
            claim=f"(and (= (bvlshr v shift_d) {bv(0, 64)}) "
            f"(=> (= v {bv(0, 64)}) (= d {bv(1, 64)})) "
            f"(=> (not (= v {bv(0, 64)})) (not (= top_nibble {bv(0, 64)}))))",
            lean=("Quantity.lt_pow_length", "Quantity.pow_length_pred_le", "Quantity.decode_encode"),
        )
    )

    out.append(
        Theorem(
            name="abi_int256_to_twos_is_truncation",
            logic="QF_BV",
            doc="ethers' branchy `toTwos(x, 256)` equals plain truncation to the low 256 bits on the whole "
            "`int256` range, and its `too low` / `too high` assertions never fire there.",
            refs=(CONTRACT_CLASS, INTERFACE, DEP_ETHERS),
            decls=TWOS_DECLS,
            hyps=INT256_RANGE,
            claim=f"(and (= (to_twos x) (bvand x mask)) "
            f"(=> (bvslt x {bv(0, W)}) (bvsle (bvneg x) limit)) "
            f"(=> (not (bvslt x {bv(0, W)})) (bvslt x limit)))",
            lean=("AbiWord.ethersToTwos_eq", "AbiWord.toTwos_lt"),
        )
    )
    out.append(
        Theorem(
            name="abi_int256_from_twos_inverts_to_twos",
            logic="QF_BV",
            doc="Round trip: decoding the word of any `int256` with ethers' `fromTwos` returns the original value.",
            refs=(CONTRACT_CLASS, INTERFACE, DEP_ETHERS),
            decls=TWOS_DECLS,
            hyps=INT256_RANGE,
            claim="(= (from_twos (to_twos x)) x)",
            lean=("AbiWord.fromTwos_toTwos", "AbiWord.toTwos_injective"),
        )
    )
    out.append(
        Theorem(
            name="abi_int256_to_twos_inverts_from_twos",
            logic="QF_BV",
            doc="Round trip in the other direction: every 256-bit word decodes to an `int256` in range that "
            "encodes back to the same word.",
            refs=(CONTRACT_CLASS, INTERFACE, DEP_ETHERS),
            decls=TWOS_DECLS,
            hyps=(f"(= (bvand x (bvnot mask)) {bv(0, W)})",),
            claim="(and (= (to_twos (from_twos x)) x) "
            "(bvsle (bvneg limit) (from_twos x)) (bvslt (from_twos x) limit))",
            lean=("AbiWord.toTwos_fromTwos", "AbiWord.fromTwos_inRange"),
        )
    )
    out.append(
        Theorem(
            name="abi_int256_sign_is_top_bit",
            logic="QF_BV",
            doc="An `int256` is negative exactly when bit 255 of its word is set.",
            refs=(CONTRACT_CLASS, INTERFACE, DEP_ETHERS),
            decls=TWOS_DECLS,
            hyps=INT256_RANGE,
            claim=f"(= (bvslt x {bv(0, W)}) (not (= (bvand (to_twos x) limit) {bv(0, W)})))",
            lean=("AbiWord.toTwos_negative_iff",),
        )
    )
    out.append(
        Theorem(
            name="abi_dynamic_padding_closed_form",
            logic="QF_BV",
            doc="ethers' conditional right-padding of dynamic payloads equals `(len + 31) & ~31`: it never "
            "truncates, adds fewer than 32 bytes, and always lands on a 32-byte boundary.",
            refs=(CONTRACT_CLASS, INTERFACE, DEP_ETHERS),
            decls=PAD_DECLS,
            hyps=(f"(bvult len {bv(1 << 53, 64)})",),
            claim=f"(and (= padded (bvand (bvadd len {bv(31, 64)}) (bvnot {bv(31, 64)}))) "
            f"(bvuge padded len) (bvult (bvsub padded len) {bv(32, 64)}) "
            f"(= (bvurem padded {bv(32, 64)}) {bv(0, 64)}))",
            lean=("AbiWord.padLen_bounds", "AbiWord.ethersPadLen_eq"),
        )
    )
    return out


# ---------------------------------------------------------------------------
# SMT-LIB2 rendering
# ---------------------------------------------------------------------------


def wrap_comment(text: str, width: int = 96) -> List[str]:
    words = text.split()
    lines: List[str] = []
    cur = ""
    for word in words:
        if cur and len(cur) + 1 + len(word) > width:
            lines.append("; " + cur)
            cur = word
        else:
            cur = (cur + " " + word).strip()
    if cur:
        lines.append("; " + cur)
    return lines


def render(th: Theorem, kind: str, pins: Dict[str, str]) -> str:
    """kind: `proof` (hyps + not claim), `vacuity` (hyps only), `witness` (hyps + claim)."""
    expect = "unsat" if kind == "proof" else "sat"
    title = {"proof": "theorem", "vacuity": "vacuity check for", "witness": "witness"}[kind]
    lines = [f"; {title} {th.name}", ";"]
    lines += wrap_comment(th.doc)
    lines.append(";")
    lines.append("; Models (source span @ pin):")
    for ref in th.refs:
        lines.append(f";   {ref.key} @ {pins.get(ref.key, 'UNPINNED')}")
    if th.lean:
        lines.append("; Unbounded Lean 4 counterpart (verify/lean/TevmEthersVerify):")
        for name in th.lean:
            lines.append(f";   {name}")
    lines.append(f"; Expected: {expect}")
    if kind == "proof":
        lines.append("; The hypotheses and the negated claim are asserted; `unsat` means no counterexample exists.")
    elif kind == "vacuity":
        lines.append("; Only the hypotheses are asserted; `sat` means they are consistent.")
    else:
        lines.append("; The hypotheses and the claim are asserted; `sat` exhibits a concrete instance.")
    lines.append(f"(set-logic {th.logic})")
    lines.append(th.decls)
    for hyp in th.hyps:
        lines.append(f"(assert {hyp})")
    if kind == "proof":
        lines.append(f"(assert (not {th.claim}))")
    elif kind == "witness":
        lines.append(f"(assert {th.claim})")
    lines.append("(check-sat)")
    return "\n".join(lines) + "\n"


@dataclasses.dataclass(frozen=True)
class Query:
    theorem: str
    kind: str
    path: Path
    text: str
    expect: str


def build_queries(theorems: Sequence[Theorem], pins: Dict[str, str], proofs: Path) -> List[Query]:
    queries: List[Query] = []
    for th in theorems:
        if th.witness:
            queries.append(
                Query(th.name, "witness", proofs / "witness" / f"{th.name}.smt2", render(th, "witness", pins), "sat")
            )
            continue
        queries.append(Query(th.name, "proof", proofs / f"{th.name}.smt2", render(th, "proof", pins), "unsat"))
        if th.hyps:
            queries.append(
                Query(th.name, "vacuity", proofs / "vacuity" / f"{th.name}.smt2", render(th, "vacuity", pins), "sat")
            )
    return queries


# ---------------------------------------------------------------------------
# Guards: pins, proof files, Lean cross-references
# ---------------------------------------------------------------------------


def current_pins(repo: Path) -> Tuple[Dict[str, str], List[str]]:
    pins: Dict[str, str] = {}
    errors: List[str] = []
    for ref in ALL_REFS:
        try:
            pins[ref.key] = span_hash(ref, repo)
        except LookupError as exc:
            errors.append(str(exc))
    return pins, errors


def check_pins(repo: Path, pins_file: Path) -> Tuple[Dict[str, str], List[str]]:
    """Compare live hashes with the pin file. Returns (live pins, errors)."""
    live, errors = current_pins(repo)
    if not pins_file.is_file():
        return live, errors + [f"{pins_file.name} is missing; review the models and run --update-pins"]
    try:
        stored = json.loads(pins_file.read_text())
    except json.JSONDecodeError as exc:
        return live, errors + [f"{pins_file.name} is not valid JSON: {exc}"]
    if not isinstance(stored, dict):
        return live, errors + [f"{pins_file.name} must be a JSON object"]
    for key, value in sorted(live.items()):
        if key not in stored:
            errors.append(f"unpinned span {key} (live {value}); review the models and run --update-pins")
        elif stored[key] != value:
            errors.append(
                f"model drift: {key} changed (pinned {stored[key]}, live {value}); "
                "re-review every model citing it, then run --update-pins"
            )
    for key in sorted(set(stored) - set(live)):
        if not any(key in err for err in errors):
            errors.append(f"stale pin {key}: no model references this span")
    return live, errors


def strip_lean(text: str) -> str:
    """Remove Lean block comments, line comments, and strings."""
    out: List[str] = []
    depth = 0
    i = 0
    n = len(text)
    while i < n:
        two = text[i : i + 2]
        if two == "/-":
            depth += 1
            i += 2
        elif depth and two == "-/":
            depth -= 1
            i += 2
        elif depth:
            out.append("\n" if text[i] == "\n" else " ")
            i += 1
        elif two == "--":
            j = text.find("\n", i)
            i = n if j < 0 else j
        elif text[i] == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == "\\" else 1
            i = j + 1
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def lean_inventory(repo: Path) -> Dict[str, List[str]]:
    """Map module name -> theorem names declared in verify/lean/TevmEthersVerify/<module>.lean."""
    inventory: Dict[str, List[str]] = {}
    root = repo / LEAN_VERIFY
    if not root.is_dir():
        return inventory
    for path in sorted(root.glob("*.lean")):
        code = strip_lean(path.read_text())
        inventory[path.stem] = re.findall(r"^\s*theorem\s+([A-Za-z_][\w']*)", code, re.M)
    return inventory


def check_lean_refs(theorems: Sequence[Theorem], repo: Path) -> List[str]:
    inventory = lean_inventory(repo)
    errors: List[str] = []
    for th in theorems:
        for qualified in th.lean:
            module, _, name = qualified.partition(".")
            if name not in inventory.get(module, []):
                errors.append(f"{th.name}: Lean counterpart {qualified} not found in {LEAN_VERIFY}/{module}.lean")
    return errors


def check_proof_files(queries: Sequence[Query], proofs: Path) -> List[str]:
    """Committed proof files must be byte-identical to the generated ones, with no extras."""
    errors: List[str] = []
    expected = {q.path for q in queries}
    for q in queries:
        if not q.path.is_file():
            errors.append(f"missing proof file {q.path.relative_to(proofs.parent)}; run without --check")
        elif q.path.read_text() != q.text:
            errors.append(f"proof drift: {q.path.relative_to(proofs.parent)} differs from the generator")
    if proofs.is_dir():
        for path in sorted(proofs.rglob("*.smt2")):
            if path not in expected:
                errors.append(f"stale proof file {path.relative_to(proofs.parent)}: no theorem generates it")
    return errors


def write_proof_files(queries: Sequence[Query], proofs: Path) -> None:
    expected = {q.path for q in queries}
    for q in queries:
        q.path.parent.mkdir(parents=True, exist_ok=True)
        if not q.path.is_file() or q.path.read_text() != q.text:
            q.path.write_text(q.text)
    for path in sorted(proofs.rglob("*.smt2")):
        if path not in expected:
            path.unlink()


# ---------------------------------------------------------------------------
# Solving
# ---------------------------------------------------------------------------


def solve_text(text: str, timeout: int, z3: str) -> Tuple[str, float]:
    """Return (first output token, seconds). Any failure yields a non-`sat`/`unsat` token."""
    start = time.monotonic()
    with tempfile.NamedTemporaryFile("w", suffix=".smt2", delete=False) as handle:
        handle.write(text)
        tmp = handle.name
    try:
        proc = subprocess.run(
            [z3, f"-T:{timeout}", tmp], capture_output=True, text=True, timeout=timeout + 30
        )
        lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
        answer = lines[0] if lines else f"no-output(exit {proc.returncode})"
        if len(lines) != 1:
            answer = f"unexpected-output({' | '.join(lines)[:120]})"
    except subprocess.TimeoutExpired:
        answer = "timeout"
    finally:
        os.unlink(tmp)
    return answer, time.monotonic() - start


def solve_all(queries: Sequence[Query], timeout: int, jobs: int, z3: str) -> List[Tuple[Query, str, float]]:
    with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as pool:
        answers = list(pool.map(lambda q: solve_text(q.text, timeout, z3), queries))
    return [(q, answer, secs) for q, (answer, secs) in zip(queries, answers)]


# ---------------------------------------------------------------------------
# Self-test: the guards must fail closed
# ---------------------------------------------------------------------------


def self_test(timeout: int, z3: Optional[str]) -> int:
    failures: List[str] = []

    def expect(condition: bool, label: str) -> None:
        print(f"  {'ok  ' if condition else 'FAIL'} {label}")
        if not condition:
            failures.append(label)

    theorems = build_theorems()
    with tempfile.TemporaryDirectory() as tmp:
        sandbox = Path(tmp)
        for ref in ALL_REFS:
            target = sandbox / ref.path
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                shutil.copyfile(REPO / ref.path, target)
        shutil.copytree(REPO / LEAN_VERIFY, sandbox / LEAN_VERIFY)
        pins_file = sandbox / "model_pins.json"
        live, errors = current_pins(sandbox)
        expect(not errors, "every span extracts from a pristine copy")
        pins_file.write_text(json.dumps(live, indent=2, sort_keys=True) + "\n")
        expect(check_pins(sandbox, pins_file)[1] == [], "pristine copy matches its pins")

        provider = sandbox / PROVIDER
        original = provider.read_text()
        provider.write_text(original.replace("batchMaxCount: 1,", "batchMaxCount: 2,"))
        errors = check_pins(sandbox, pins_file)[1]
        expect(
            any("model drift" in e and "::constructor" in e for e in errors),
            "editing batchMaxCount in the constructor is reported as model drift",
        )
        provider.write_text(original.replace("this.#transport.sendBulk(", "this.#transport.send("))
        errors = check_pins(sandbox, pins_file)[1]
        expect(any("model drift" in e and "::_send" in e for e in errors), "editing `_send` is reported as model drift")
        provider.write_text(original.replace("reason?.code ?? -32000", "-32603"))
        errors = check_pins(sandbox, pins_file)[1]
        expect(
            any("model drift" in e and "::toJsonRpcError" in e for e in errors),
            "changing the synthesized error code is reported as model drift",
        )
        provider.write_text(original.replace("isObjectLike && 'tevm' in", "'tevm' in"))
        errors = check_pins(sandbox, pins_file)[1]
        expect(
            any("model drift" in e and "::resolveTevmNode" in e for e in errors),
            "removing the `in` guard is reported as model drift",
        )
        provider.write_text(original.replace("const resolveTevmNode = ", "const resolveNode = "))
        errors = check_pins(sandbox, pins_file)[1]
        expect(any("resolveTevmNode" in e and "not found" in e for e in errors), "a renamed span is reported as stale")
        provider.write_text(original.replace("\t\tthis._start()\n", "\t\tthis._start()\n\t\t// reviewed\n"))
        errors = check_pins(sandbox, pins_file)[1]
        expect(any("::constructor" in e for e in errors), "a comment added inside a pinned span is reported")
        provider.write_text(original.replace(" * Sends a request using", " * Sends one request using"))
        expect(check_pins(sandbox, pins_file)[1] == [], "editing prose outside every pinned span is ignored")
        provider.write_text(original)

        lock = sandbox / LOCKFILE
        lock_text = lock.read_text()
        _, identity = extract_lock_identity(lock_text, "ethers")
        integrity = identity.split(" ", 1)[1]
        lock.write_text(lock_text.replace(integrity, integrity[:-4] + "AAA="))
        errors = check_pins(sandbox, pins_file)[1]
        expect(
            any("model drift" in e and "::ethers" in e for e in errors),
            "a different ethers tarball is reported as model drift",
        )
        lock.write_text(lock_text)

        tampered = dict(live)
        first = sorted(tampered)[0]
        tampered[first] = "0" * 16
        pins_file.write_text(json.dumps(tampered))
        expect(any("model drift" in e for e in check_pins(sandbox, pins_file)[1]), "a mutated pin value is rejected")
        extra = dict(live)
        extra["src/TevmProvider.js::removed"] = "0" * 16
        pins_file.write_text(json.dumps(extra))
        expect(any("stale pin" in e for e in check_pins(sandbox, pins_file)[1]), "a stale pin entry is rejected")
        missing = dict(live)
        del missing[first]
        pins_file.write_text(json.dumps(missing))
        expect(any("unpinned span" in e for e in check_pins(sandbox, pins_file)[1]), "a deleted pin entry is rejected")
        pins_file.unlink()
        expect(any("is missing" in e for e in check_pins(sandbox, pins_file)[1]), "a missing pin file is rejected")
        pins_file.write_text("{")
        expect(any("not valid JSON" in e for e in check_pins(sandbox, pins_file)[1]), "a corrupt pin file is rejected")

        proofs = sandbox / "proofs"
        queries = build_queries(theorems, live, proofs)
        write_proof_files(queries, proofs)
        expect(check_proof_files(queries, proofs) == [], "freshly generated proof files match the generator")
        victim = queries[0].path
        victim.write_text(victim.read_text().replace("(assert (not ", "(assert ("))
        expect(any("proof drift" in e for e in check_proof_files(queries, proofs)), "an edited proof file is rejected")
        victim.unlink()
        expect(any("missing proof" in e for e in check_proof_files(queries, proofs)), "a deleted proof file is rejected")
        (proofs / "orphan.smt2").write_text("(check-sat)\n")
        expect(any("stale proof" in e for e in check_proof_files(queries, proofs)), "an orphan proof file is rejected")

        expect(check_lean_refs(theorems, sandbox) == [], "every Lean cross-reference resolves")
        lean_file = sandbox / LEAN_VERIFY / "SendFraming.lean"
        lean_file.write_text(lean_file.read_text().replace("theorem demux_batch ", "theorem demux_batch_renamed "))
        expect(
            any("SendFraming.demux_batch" in e for e in check_lean_refs(theorems, sandbox)),
            "a renamed Lean theorem breaks its cross-reference",
        )
        lean_file.write_text("-- theorem demux_batch is only mentioned in a comment\n")
        expect(
            any("SendFraming.demux_batch" in e for e in check_lean_refs(theorems, sandbox)),
            "a Lean theorem name inside a comment does not count",
        )

    if z3 is None:
        expect(False, "z3 is on PATH (solver mutation tests need it)")
    else:
        pins = current_pins(REPO)[0]
        by_name = {th.name: th for th in theorems}
        # Each mutant weakens a hypothesis or strengthens a claim; the solver must find a counterexample.
        mutants = [
            ("dropping the distinct-id hypothesis", "send_frame_demux_permuted_batch", lambda t: dataclasses.replace(
                t, hyps=tuple(h for h in t.hyps if not h.startswith("(distinct id")))),
            ("claiming batchMaxCount 2 still yields single payloads", "drain_batch_max_one_is_single_payload",
             lambda t: dataclasses.replace(t, hyps=("(= max 2)",) + t.hyps[1:], claim="(= batch_len 1)")),
            ("dropping the int256 range from the round trip", "abi_int256_from_twos_inverts_to_twos",
             lambda t: dataclasses.replace(t, hyps=())),
            ("claiming padding adds fewer than 31 bytes", "abi_dynamic_padding_closed_form", lambda t: dataclasses.replace(
                t, claim=f"(bvult (bvsub padded len) {bv(31, 64)})")),
            ("dropping the backend's id preservation", "send_frame_single_response_carries_request_id",
             lambda t: dataclasses.replace(t, hyps=())),
            ("letting a thrown send keep the backend's id", "send_frame_single_response_carries_request_id",
             lambda t: dataclasses.replace(t, decls=t.decls.replace("(ite threw req_id backend_id)", "backend_id"))),
            ("claiming a partial transport is accepted", "client_resolution_partial_transport_rejected",
             lambda t: dataclasses.replace(t, claim="accepted")),
            ("claiming every value has a non-zero leading digit", "quantity_canonical_digit_count_u64",
             lambda t: dataclasses.replace(t, claim=f"(not (= top_nibble {bv(0, 64)}))")),
        ]
        for label, name, mutate in mutants:
            answer, _ = solve_text(render(mutate(by_name[name]), "proof", pins), timeout, z3)
            expect(answer == "sat", f"mutant is refuted ({label}): solver answered {answer}")
        answer, _ = solve_text("(set-logic QF_BV)\n(assert (", timeout, z3)
        expect(answer not in ("sat", "unsat"), f"malformed SMT-LIB is not mistaken for an answer ({answer[:40]})")

    print(f"self-test: {'PASS' if not failures else 'FAIL'} ({len(failures)} failed)")
    return 1 if failures else 0


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="CI mode: write nothing; fail on pin, proof-file, or solver drift")
    ap.add_argument("--check-pins", action="store_true", help="verify pins, proof files, and Lean cross-references without a solver")
    ap.add_argument("--update-pins", action="store_true", help="re-pin modeled spans after reviewing the models")
    ap.add_argument("--emit-only", action="store_true", help="write .smt2 files without solving")
    ap.add_argument("--self-test", action="store_true", help="mutate pins, sources, proofs, and theorems; every guard must trip")
    ap.add_argument("--only", default="", help="regex; solve only matching theorems")
    ap.add_argument("--timeout", type=int, default=60, help="per-query solver timeout in seconds")
    ap.add_argument("--jobs", type=int, default=0, help="parallel solver processes (default: CPU count)")
    ap.add_argument("--no-vacuity", action="store_true", help="skip hypothesis consistency checks")
    ap.add_argument("--list", action="store_true", help="list theorems and exit")
    args = ap.parse_args()

    theorems = build_theorems()
    names = [th.name for th in theorems]
    if len(set(names)) != len(names):
        print("error: duplicate theorem names", file=sys.stderr)
        return 1
    if args.list:
        for th in theorems:
            kind = "witness" if th.witness else "theorem"
            print(f"{kind:8} {th.logic:7} {th.name}  [{', '.join(r.key for r in th.refs)}]")
        return 0

    z3 = shutil.which("z3")
    if args.self_test:
        return self_test(args.timeout, z3)

    if args.update_pins:
        live, errors = current_pins(REPO)
        if errors:
            for err in errors:
                print(f"error: {err}", file=sys.stderr)
            return 1
        PINS_FILE.write_text(json.dumps(live, indent=2, sort_keys=True) + "\n")
        print(f"pinned {len(live)} spans in {PINS_FILE.relative_to(REPO)}")

    read_only = args.check or args.check_pins
    live, errors = check_pins(REPO, PINS_FILE)
    errors += check_lean_refs(theorems, REPO)
    queries = build_queries(theorems, live, PROOFS)
    if read_only:
        errors += check_proof_files(queries, PROOFS)
    elif not errors:
        write_proof_files(queries, PROOFS)
    if errors:
        for err in errors:
            print(f"error: {err}", file=sys.stderr)
        print(f"FAIL: {len(errors)} guard error(s); no proof was accepted", file=sys.stderr)
        return 1

    n_theorems = sum(1 for th in theorems if not th.witness)
    n_witness = len(theorems) - n_theorems
    n_vacuity = 0 if args.no_vacuity else sum(1 for q in queries if q.kind == "vacuity")
    cited = {ref.key for th in theorems for ref in th.refs}
    print(
        f"guards ok: {len(live)} source pins ({len(cited)} cited by SMT theorems), "
        f"{len(queries)} proof files, {sum(len(th.lean) for th in theorems)} Lean cross-references"
    )
    if args.check_pins or args.emit_only:
        return 0

    if z3 is None:
        print("FAIL: z3 not found on PATH; no proof was accepted", file=sys.stderr)
        return 1
    selected = [q for q in queries if re.search(args.only, q.theorem)] if args.only else list(queries)
    if args.no_vacuity:
        selected = [q for q in selected if q.kind != "vacuity"]
    if not selected:
        print("FAIL: --only matched no theorem", file=sys.stderr)
        return 1
    jobs = args.jobs or os.cpu_count() or 1
    results = solve_all(selected, args.timeout, jobs, z3)
    bad = 0
    for q, answer, secs in results:
        ok = answer == q.expect
        bad += 0 if ok else 1
        print(f"{'ok  ' if ok else 'FAIL'} {q.kind:8} {q.theorem:48} {answer:6} (expected {q.expect}) {secs * 1000:7.0f} ms")
    total_ms = sum(secs for _, _, secs in results) * 1000
    version = subprocess.run([z3, "--version"], capture_output=True, text=True).stdout.strip()
    print(
        f"{'FAIL' if bad else 'PASS'}: {len(results) - bad}/{len(results)} queries as expected "
        f"({n_theorems} theorems unsat, {n_witness} witnesses sat, {n_vacuity} vacuity checks sat"
        f"{'' if not args.only else ', filtered by --only'}); {len(live)} source pins; "
        f"{total_ms:.0f} ms solver time; {version}"
    )
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
