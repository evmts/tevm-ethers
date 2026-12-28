#!/usr/bin/env python3
"""Enforce complete, up-to-date safety audit coverage in SAFETY.md.

Run from the repository root:

    python3 scripts/check-safety-audit.py             # exit 0 or 1
    python3 scripts/check-safety-audit.py --stats     # coverage and proof-tier summary
    python3 scripts/check-safety-audit.py --dump-json # machine-readable scan output
    python3 scripts/check-safety-audit.py --self-test # run embedded regression tests

What this linter enforces
-------------------------
1. Every production source file under `src/` (`.js`, `.ts`, `.d.ts`; spec, fuzz,
   and bench files excluded) is lexically scanned with comments and string
   contents masked.
2. Every safety-relevant operation is extracted and grouped by
   `(file_path, qualified_scope)` with an exact sorted operation-count signature
   (for example `await:1, backend-call:2, cast:2`). The operation kinds are:

     import        dependency edge into the module
     export        named public API surface
     reexport-all  wildcard public API surface (`export * from`)
     extends       inheritance from a dependency class
     throw         error boundary
     catch         exception handler (an error is intercepted here)
     await         suspension point (interleaving boundary)
     guard         runtime type check (`typeof`, `'key' in`, `Array.isArray`)
     cast          type assertion (JSDoc `/** @type {T} */ (x)` or TypeScript `as`)
     any           use of the `any` type (type-safety hole)
     suppress      checker suppression (`@ts-ignore`, `@ts-expect-error`, `biome-ignore`, ...)
     new           object construction
     this-write    instance state mutation (`this.x = ...`)
     backend-call  call crossing into the Tevm node (`this.tevm.x(...)`)
     self-call     call into inherited ethers machinery (`this.x(...)`, `super(...)`)
     dep-call      direct call of an imported dependency binding
     member-call   any other method call on a value

3. Every scanned `(file_path, qualified_scope)` must appear in `SAFETY.md` between
   `<!-- SAFETY_AUDIT_REGISTRY_START -->` and `<!-- SAFETY_AUDIT_REGISTRY_END -->` with:
     - an exact matching operation signature, so adding even one cast, `await`,
       `throw`, or backend call inside an existing function fails CI immediately,
     - no stale or duplicate entries,
     - a mandatory `[ARG]` tag and a substantive English safety argument
       (at least 25 non-placeholder characters),
     - valid on-disk paths for every referenced `[FV]`, `[FUZZ]`, and `[TEST]`
       artifact, each under the directory its tier allows.
4. The summary table between `<!-- SAFETY_AUDIT_SUMMARY_START -->` and
   `<!-- SAFETY_AUDIT_SUMMARY_END -->` must equal the scanner's own counts.
"""

from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import tempfile
import unittest
from typing import Dict, List, Optional, Sequence, Set, Tuple

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

REGISTRY_START = "<!-- SAFETY_AUDIT_REGISTRY_START -->"
REGISTRY_END = "<!-- SAFETY_AUDIT_REGISTRY_END -->"
SUMMARY_START = "<!-- SAFETY_AUDIT_SUMMARY_START -->"
SUMMARY_END = "<!-- SAFETY_AUDIT_SUMMARY_END -->"

SCAN_DIRS = ("src",)
SCAN_SUFFIXES = (".js", ".ts")
EXCLUDED_SUFFIXES = (".spec.ts", ".spec.js", ".bench.ts", ".bench.js", ".test.ts", ".test.js")

MODULE_SCOPE = "<module>"
MIN_ARGUMENT_CHARS = 25
PLACEHOLDER = re.compile(r"\b(?:todo|tbd|fixme|xxx|n/a|placeholder|lorem)\b", re.I)

# Directory prefixes (or exact files) each proof tier may reference.
TIER_ROOTS: Dict[str, Tuple[str, ...]] = {
    "FV": ("verify/lean/", "verify/smt/"),
    "FUZZ": ("src/", "test/differential/"),
    "TEST": ("src/", "test/", "bench/"),
}
TIER_SUFFIXES: Dict[str, Tuple[str, ...]] = {
    "FV": (".lean", ".smt2", ".py", ".json"),
    "FUZZ": (".fuzz.spec.ts", ".mjs"),
    "TEST": (".spec.ts", ".test.mjs", ".mjs", ".bench.ts"),
}
TIERS = ("FV", "FUZZ", "TEST", "ARG")

SUPPRESS = re.compile(r"@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore|eslint-disable")
JSDOC_CAST = re.compile(r"/\*\*\s*@type\s*\{([^*]*?)\}\s*\*/\s*\(", re.S)
IDENT = r"[A-Za-z_$][\w$]*"


# `/` starts a regular expression only where an expression can start; elsewhere it divides.
REGEX_START = re.compile(r"(?:^|[(,=:\[!&|?{;+]|=>|\b(?:return|typeof|case|in|of|void|await))\s*$")
REGEX = re.compile(r"(/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+)/[a-z]*")


def mask(text: str, keep: Sequence[Tuple[int, int]] = ()) -> str:
    """Blank comments and string contents, keeping offsets, newlines, and quote characters."""
    out = list(text)
    n = len(text)

    def blank(a: int, b: int) -> None:
        for k in range(a, min(b, n)):
            if out[k] != "\n":
                out[k] = " "

    i = 0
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
            blank(i + 1, j)
            i = j + 1
        elif c == "/" and REGEX_START.search("".join(out[max(0, i - 200) : i])) and (regex := REGEX.match(text, i)):
            blank(i + 1, regex.end(1))
            i = regex.end()
        else:
            i += 1
    return "".join(out)


def statement_end(masked: str, start: int, base_depth: int = 0) -> int:
    """Offset of the newline ending the statement that starts at `start`.

    The statement ends at the first newline at bracket depth `base_depth` whose
    next line is blank or not more indented than the statement's first line.
    """
    line_start = masked.rfind("\n", 0, start) + 1
    indent = len(masked[line_start:start]) - len(masked[line_start:start].lstrip())
    indent = max(indent, start - line_start - len(masked[line_start:start].lstrip()))
    depth = base_depth
    i = start
    n = len(masked)
    while i < n:
        c = masked[i]
        if c in "({[":
            depth += 1
        elif c in ")}]":
            depth -= 1
            if depth < base_depth:
                return i
        elif c == "\n" and depth == base_depth:
            nxt_end = masked.find("\n", i + 1)
            nxt = masked[i + 1 : n if nxt_end < 0 else nxt_end]
            nxt_indent = len(nxt) - len(nxt.lstrip())
            if not nxt.strip() or nxt_indent <= indent:
                return i
        i += 1
    return n


TOP_DECL = re.compile(
    r"^(?:export[ \t]+)?(?:default[ \t]+)?(?:declare[ \t]+)?(?:abstract[ \t]+)?(?:async[ \t]+)?"
    r"(const|let|var|function\*?|class|type|interface|enum)[ \t]+(" + IDENT + r")",
    re.M,
)
MEMBER_DECL = re.compile(
    r"^[ \t]+(?:static[ \t]+)?(?:async[ \t]+)?(?:get[ \t]+|set[ \t]+)?(#?" + IDENT + r")[ \t]*(?=\(|=[^=>]|$|;)",
    re.M,
)
MEMBER_KEYWORDS = {"if", "for", "while", "switch", "return", "throw", "await", "super", "new", "else", "try", "catch"}


def depth_map(masked: str) -> List[int]:
    depths = [0] * (len(masked) + 1)
    depth = 0
    for i, c in enumerate(masked):
        if c in ")}]":
            depth -= 1
        depths[i] = depth
        if c in "({[":
            depth += 1
    depths[len(masked)] = depth
    return depths


def find_scopes(masked: str) -> List[Tuple[int, int, str]]:
    """Return (start, end, qualified name) spans. Later (inner) spans shadow outer ones."""
    depths = depth_map(masked)
    scopes: List[Tuple[int, int, str]] = []
    for m in TOP_DECL.finditer(masked):
        if depths[m.start()] != 0:
            continue
        kind, name = m.group(1), m.group(2)
        end = statement_end(masked, m.start())
        scopes.append((m.start(), end, name))
        if kind != "class":
            continue
        body_open = masked.find("{", m.end(), end)
        if body_open < 0:
            continue
        for mm in MEMBER_DECL.finditer(masked, body_open + 1, end):
            member = mm.group(1)
            name_at = mm.start(1)
            if depths[name_at] != 1 or member in MEMBER_KEYWORDS:
                continue
            member_end = statement_end(masked, name_at, base_depth=1)
            scopes.append((mm.start(), min(member_end, end), f"{name}.{member}"))
    return scopes


def scope_at(scopes: Sequence[Tuple[int, int, str]], offset: int) -> str:
    best: Optional[Tuple[int, int, str]] = None
    for span in scopes:
        if span[0] <= offset <= span[1] and (best is None or span[1] - span[0] <= best[1] - best[0]):
            best = span
    return best[2] if best else MODULE_SCOPE


def imported_values(masked: str, raw: str) -> Set[str]:
    """Names bound by non-type imports (callable dependency bindings)."""
    names: Set[str] = set()
    for m in re.finditer(r"^[ \t]*import[ \t]+(?!type\b)([^;\n]*?(?:\{[^}]*\})?[^;\n]*?)[ \t]+from\b", masked, re.M | re.S):
        clause = m.group(1)
        braces = re.search(r"\{([^}]*)\}", clause, re.S)
        if braces:
            for part in braces.group(1).split(","):
                part = part.strip()
                if not part or part.startswith("type "):
                    continue
                names.add(part.split(" as ")[-1].strip())
            clause = clause[: braces.start()]
        for part in clause.split(","):
            part = part.strip()
            if part.startswith("* as "):
                names.add(part[5:].strip())
            elif re.fullmatch(IDENT, part):
                names.add(part)
    return names


def scan_text(raw: str, is_typescript: bool) -> Dict[str, Dict[str, int]]:
    """Return scope -> {operation kind -> count} for one source file."""
    masked = mask(raw)
    scopes = find_scopes(masked)
    ops: Dict[str, Dict[str, int]] = collections.defaultdict(lambda: collections.defaultdict(int))

    def add(kind: str, offset: int) -> None:
        ops[scope_at(scopes, offset)][kind] += 1

    module_statement_spans: List[Tuple[int, int]] = []
    for m in re.finditer(r"^[ \t]*import\b", masked, re.M):
        add("import", m.start())
        module_statement_spans.append((m.start(), statement_end(masked, m.start())))
    for m in re.finditer(r"^[ \t]*export\b[ \t]*(\*)?", masked, re.M):
        add("reexport-all" if m.group(1) else "export", m.start())
        if re.match(r"[ \t]*export\b[ \t]*(?:\*|type[ \t]*\{|\{)", masked[m.start() :]):
            module_statement_spans.append((m.start(), statement_end(masked, m.start())))

    def in_module_statement(offset: int) -> bool:
        return any(a <= offset <= b for a, b in module_statement_spans)

    for m in SUPPRESS.finditer(raw):
        add("suppress", m.start())
    for m in JSDOC_CAST.finditer(raw):
        add("cast", m.start())
        if not is_typescript and re.search(r"\bany\b", m.group(1)):
            add("any", m.start())
    if is_typescript:
        for m in re.finditer(r"\bany\b", masked):
            add("any", m.start())
        for m in re.finditer(r"\bas[ \t]+(?!const\b)" + IDENT, masked):
            if not in_module_statement(m.start()):
                add("cast", m.start())
        for m in re.finditer(r"\bsatisfies\b|!\.|!\)", masked):
            add("cast", m.start())

    simple = (
        ("throw", r"\bthrow\b"),
        ("await", r"\bawait\b"),
        ("catch", r"\bcatch\b"),
        ("extends", r"\bclass[ \t]+" + IDENT + r"[ \t]+extends\b"),
        ("new", r"\bnew[ \t]+" + IDENT + r"(?:\." + IDENT + r")*[ \t]*\("),
        ("this-write", r"\bthis\.#?" + IDENT + r"[ \t]*=(?![=>])"),
        ("backend-call", r"\bthis\.tevm\." + IDENT + r"[ \t]*\("),
        ("guard", r"\btypeof\b(?![ \t]+" + IDENT + r"[ \t]*[;,)\]>}\n&|])|['\"`][ \t]+in[ \t]|\bArray\.isArray[ \t]*\("),
    )
    for kind, pattern in simple:
        for m in re.finditer(pattern, masked):
            add(kind, m.start())
    for m in re.finditer(r"\bthis\.(#?" + IDENT + r")[ \t]*\(|\bsuper[ \t]*\(", masked):
        add("self-call", m.start())
    for m in re.finditer(r"\.(#?" + IDENT + r")[ \t]*\(", masked):
        before = masked[max(0, m.start() - 12) : m.start()]
        if before.endswith("this") or before.endswith("this.tevm") or before.endswith("Array"):
            continue
        add("member-call", m.start())
    for name in sorted(imported_values(masked, raw)):
        for m in re.finditer(r"(?<![\w$.])" + re.escape(name) + r"[ \t]*\(", masked):
            if masked[max(0, m.start() - 4) : m.start()].strip() == "new":
                continue
            add("dep-call", m.start())
    return {scope: dict(kinds) for scope, kinds in ops.items()}


def is_production(path: pathlib.Path) -> bool:
    name = path.name
    return name.endswith(SCAN_SUFFIXES) and not name.endswith(EXCLUDED_SUFFIXES)


def scan_repo(root: pathlib.Path) -> Tuple[Dict[Tuple[str, str], Dict[str, int]], List[str]]:
    """Return ((file, scope) -> ops, sorted list of every scanned production file)."""
    inventory: Dict[Tuple[str, str], Dict[str, int]] = {}
    files: List[str] = []
    for scan_dir in SCAN_DIRS:
        base = root / scan_dir
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*")):
            if not path.is_file() or not is_production(path):
                continue
            rel = path.relative_to(root).as_posix()
            files.append(rel)
            for scope, kinds in scan_text(path.read_text(), path.suffix == ".ts").items():
                inventory[(rel, scope)] = kinds
    return inventory, files


def signature(kinds: Dict[str, int]) -> str:
    return ", ".join(f"{kind}:{count}" for kind, count in sorted(kinds.items()))


# ---------------------------------------------------------------------------
# SAFETY.md registry
# ---------------------------------------------------------------------------


def between(text: str, start: str, end: str, label: str, errors: List[str]) -> Optional[str]:
    if text.count(start) != 1 or text.count(end) != 1:
        errors.append(f"SAFETY.md must contain exactly one {label} marker pair")
        return None
    a = text.index(start) + len(start)
    b = text.index(end)
    if b < a:
        errors.append(f"SAFETY.md {label} end marker precedes its start marker")
        return None
    return text[a:b]


def split_row(line: str) -> List[str]:
    cells = re.split(r"(?<!\\)\|", line.strip())
    return [cell.strip().replace("\\|", "|") for cell in cells[1:-1]]


def unquote(cell: str) -> str:
    cell = cell.strip()
    return cell[1:-1] if len(cell) >= 2 and cell[0] == "`" and cell[-1] == "`" else cell


def parse_proofs(cell: str) -> Tuple[Dict[str, List[str]], List[str]]:
    """Parse `[FV] `a`, `b`; [FUZZ] `c`; [TEST] `d`; [ARG]` into tier -> paths."""
    tiers: Dict[str, List[str]] = {}
    problems: List[str] = []
    for part in cell.split(";"):
        part = part.strip()
        if not part:
            continue
        m = re.match(r"\[([A-Z]+)\]\s*(.*)$", part, re.S)
        if not m or m.group(1) not in TIERS:
            problems.append(f"unrecognized proof tag in `{part[:40]}`")
            continue
        tier = m.group(1)
        if tier in tiers:
            problems.append(f"duplicate [{tier}] tag")
            continue
        paths = re.findall(r"`([^`]+)`", m.group(2))
        leftover = re.sub(r"`[^`]+`", "", m.group(2)).replace(",", "").strip()
        if leftover:
            problems.append(f"[{tier}] has text outside backticked paths: `{leftover[:40]}`")
        tiers[tier] = paths
    return tiers, problems


def check(root: pathlib.Path) -> Tuple[List[str], Dict[str, object]]:
    """Return (errors, stats)."""
    errors: List[str] = []
    inventory, files = scan_repo(root)
    stats: Dict[str, object] = {}
    safety = root / "SAFETY.md"
    if not safety.is_file():
        return ["SAFETY.md is missing"], stats
    text = safety.read_text()
    registry = between(text, REGISTRY_START, REGISTRY_END, "registry", errors)
    if registry is None:
        return errors, stats

    seen: Dict[Tuple[str, str], int] = {}
    tier_counts = {tier: 0 for tier in TIERS}
    referenced: Set[str] = set()
    for lineno, line in enumerate(registry.splitlines(), 1):
        if not line.lstrip().startswith("|"):
            continue
        cells = split_row(line)
        if len(cells) != 5:
            errors.append(f"registry line {lineno}: expected 5 columns, found {len(cells)}")
            continue
        if cells[0] == "File" or set(cells[0]) <= set("-: "):
            continue
        file_path, scope, ops_cell = unquote(cells[0]), unquote(cells[1]), unquote(cells[2])
        key = (file_path, scope)
        label = f"{file_path} :: {scope}"
        if key in seen:
            errors.append(f"duplicate registry entry {label} (lines {seen[key]} and {lineno})")
            continue
        seen[key] = lineno
        if key not in inventory:
            errors.append(f"stale registry entry {label}: no such scope with audited operations in production source")
            continue
        expected = signature(inventory[key])
        if ops_cell != expected:
            errors.append(f"operation drift in {label}: SAFETY.md says `{ops_cell}`, source has `{expected}`")
        tiers, problems = parse_proofs(cells[3])
        errors.extend(f"{label}: {problem}" for problem in problems)
        if "ARG" not in tiers:
            errors.append(f"{label}: missing mandatory [ARG] tag")
        elif tiers["ARG"]:
            errors.append(f"{label}: [ARG] takes no paths; the argument is the last column")
        if not any(tiers.get(tier) for tier in ("FV", "FUZZ", "TEST")):
            errors.append(f"{label}: needs at least one [FV], [FUZZ], or [TEST] artifact besides [ARG]")
        for tier in ("FV", "FUZZ", "TEST"):
            if tier in tiers and not tiers[tier]:
                errors.append(f"{label}: [{tier}] lists no artifact")
            paths = tiers.get(tier, [])
            if len(set(paths)) != len(paths):
                errors.append(f"{label}: duplicate [{tier}] artifact in proof list")
            for path in paths:
                referenced.add(path)
                if not (root / path).is_file():
                    errors.append(f"{label}: [{tier}] artifact `{path}` does not exist")
                elif not path.startswith(TIER_ROOTS[tier]) or not path.endswith(TIER_SUFFIXES[tier]):
                    errors.append(f"{label}: `{path}` is not a valid [{tier}] artifact location")
        for tier in TIERS:
            if tier == "ARG":
                tier_counts[tier] += 1 if "ARG" in tiers else 0
            elif tiers.get(tier):
                tier_counts[tier] += 1
        argument = re.sub(r"`[^`]*`", "x", cells[4])
        if len(re.sub(r"\s+", "", argument)) < MIN_ARGUMENT_CHARS or PLACEHOLDER.search(cells[4]):
            errors.append(f"{label}: safety argument is missing, too short, or a placeholder")

    for key in sorted(set(inventory) - set(seen)):
        errors.append(
            f"unaudited scope {key[0]} :: {key[1]} with operations `{signature(inventory[key])}`; "
            "add a SAFETY.md registry row"
        )

    op_totals: Dict[str, int] = collections.defaultdict(int)
    for kinds in inventory.values():
        for kind, count in kinds.items():
            op_totals[kind] += count
    files_with_ops = sorted({key[0] for key in inventory})
    stats.update(
        {
            "files_scanned": len(files),
            "files_with_operations": len(files_with_ops),
            "scopes": len(inventory),
            "operations": sum(op_totals.values()),
            "operation_kinds": dict(sorted(op_totals.items())),
            "registry_entries": len(seen),
            "tier_counts": tier_counts,
            "artifacts_referenced": len(referenced),
        }
    )

    summary = between(text, SUMMARY_START, SUMMARY_END, "summary", errors)
    if summary is not None:
        claimed: Dict[str, str] = {}
        for line in summary.splitlines():
            cells = split_row(line) if line.lstrip().startswith("|") else []
            if len(cells) == 2 and cells[0] != "Metric" and not set(cells[0]) <= set("-: "):
                claimed[cells[0]] = cells[1].replace("*", "").strip()
        total = len(inventory)
        wanted = {
            "Production source files scanned": str(len(files)),
            "Audited `(file, scope)` entries": str(total),
            "Tracked safety-relevant operations": str(sum(op_totals.values())),
            "Scopes backed by `[FV]`": f"{tier_counts['FV']} / {total}",
            "Scopes backed by `[FUZZ]`": f"{tier_counts['FUZZ']} / {total}",
            "Scopes backed by `[TEST]`": f"{tier_counts['TEST']} / {total}",
            "Scopes backed by `[ARG]`": f"{tier_counts['ARG']} / {total}",
            "`any` types": str(op_totals.get("any", 0)),
            "Type casts": str(op_totals.get("cast", 0)),
            "Checker suppressions": str(op_totals.get("suppress", 0)),
        }
        for metric, value in wanted.items():
            if metric not in claimed:
                errors.append(f"summary table is missing the row `{metric}` (expected {value})")
            elif claimed[metric] != value:
                errors.append(f"summary drift: `{metric}` says {claimed[metric]}, scanner counts {value}")
        for metric in sorted(set(claimed) - set(wanted)):
            errors.append(f"summary table has an unchecked row `{metric}`; remove it or teach the linter to verify it")
    return errors, stats


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------

FIXTURE_JS = """\
import { helper } from 'dep'
import { Base } from 'base'

/** @type {number} */
const limit = 3

const pick = (value) => {
\tconst node = /** @type {any} */ (typeof value === 'object' && 'x' in value ? value.x : value)
\tif (!node) {
\t\tthrow new TypeError('bad // not a comment')
\t}
\treturn helper(node)
}

export class Thing extends Base {
\tstatic create = async (options) => {
\t\tconst inner = helper(options)
\t\tawait inner.ready()
\t\treturn new Thing(inner)
\t}

\tstate

\tconstructor(inner) {
\t\tsuper(inner)
\t\tthis.state = pick(inner)
\t\tthis._start()
\t}

\trun = async (payload) => {
\t\tif (Array.isArray(payload)) {
\t\t\treturn this.tevm.sendBulk(payload)
\t\t}
\t\treturn [await this.tevm.send(payload)]
\t}
}
"""

FIXTURE_TS = """\
import type { Abi } from 'dep'
import { type Other, value as renamed } from 'dep'

export type Loose<T extends ReadonlyArray<any> = ReadonlyArray<any>> = {
\t[K in keyof T]: T[K]
}

export type Multi<T> = T extends { readonly type: 'a' }
\t? any
\t: T extends { readonly type: 'b' }
\t\t? string
\t\t: never

export const narrowed = renamed() as unknown as Abi
export * from './other.js'
"""


class ScannerTests(unittest.TestCase):
    def test_mask_keeps_offsets_and_blanks_comments_and_strings(self) -> None:
        raw = "a = 'throw' // throw\n/* await */ b = `x${1}`\n"
        masked = mask(raw)
        self.assertEqual(len(masked), len(raw))
        self.assertNotIn("throw", masked)
        self.assertNotIn("await", masked)
        self.assertEqual(masked.count("\n"), raw.count("\n"))

    def test_mask_reads_a_quote_in_a_regular_expression(self) -> None:
        for regex in ('/"/g', "/[/'\"]/", "/\\/`/u"):
            text = f"const clean = (s) => s.replace({regex}, '')\nconst risky = () => JSON.parse(input)\n"
            masked = mask(text)
            self.assertEqual(len(masked), len(text))
            self.assertIn("JSON.parse(input)", masked, regex)
        self.assertEqual(mask("const half = total / 2 / count\n"), "const half = total / 2 / count\n")
        self.assertEqual(mask("const r = (a + b) / 2 + '/'\n"), "const r = (a + b) / 2 + ' '\n")

    def test_javascript_scopes_and_signatures(self) -> None:
        ops = scan_text(FIXTURE_JS, is_typescript=False)
        self.assertEqual(ops[MODULE_SCOPE], {"import": 2})
        self.assertEqual(signature(ops["pick"]), "any:1, cast:1, dep-call:1, guard:2, new:1, throw:1")
        self.assertEqual(ops["Thing"], {"export": 1, "extends": 1})
        self.assertEqual(signature(ops["Thing.create"]), "await:1, dep-call:1, member-call:1, new:1")
        self.assertEqual(signature(ops["Thing.constructor"]), "self-call:2, this-write:1")
        self.assertEqual(signature(ops["Thing.run"]), "await:1, backend-call:2, guard:1")
        self.assertNotIn("Thing.state", ops)
        self.assertNotIn("limit", ops)

    def test_typescript_any_casts_and_multiline_types(self) -> None:
        ops = scan_text(FIXTURE_TS, is_typescript=True)
        self.assertEqual(ops[MODULE_SCOPE], {"import": 2, "reexport-all": 1})
        self.assertEqual(ops["Loose"], {"any": 2, "export": 1})
        self.assertEqual(ops["Multi"], {"any": 1, "export": 1})
        self.assertEqual(signature(ops["narrowed"]), "cast:2, dep-call:1, export:1")

    def test_one_added_operation_changes_the_signature(self) -> None:
        before = scan_text(FIXTURE_JS, is_typescript=False)
        after = scan_text(FIXTURE_JS.replace("return [await this.tevm.send(payload)]", "await 0\n\t\treturn [await this.tevm.send(payload)]"), False)
        self.assertNotEqual(signature(before["Thing.run"]), signature(after["Thing.run"]))
        self.assertEqual(after["Thing.run"]["await"], 2)

    def test_catch_blocks_and_promise_catch_are_counted(self) -> None:
        source = "export const f = async (x) => {\n\ttry {\n\t\treturn await x()\n\t} catch (reason) {\n\t\treturn x.other().catch(() => 0)\n\t}\n}\n"
        ops = scan_text(source, is_typescript=False)
        self.assertEqual(ops["f"]["catch"], 2)

    def test_suppressions_are_counted_from_comments(self) -> None:
        ops = scan_text("// @ts-expect-error reason\nexport const x = 1\n", is_typescript=True)
        self.assertEqual(ops[MODULE_SCOPE], {"suppress": 1})


class RegistryTests(unittest.TestCase):
    def make_repo(self, tmp: str) -> pathlib.Path:
        root = pathlib.Path(tmp)
        (root / "src").mkdir()
        (root / "src" / "a.js").write_text("export const f = async (x) => {\n\tif (!x) throw new Error('no')\n\treturn await x.go()\n}\n")
        (root / "src" / "a.spec.ts").write_text("throw new Error('ignored')\n")
        (root / "verify" / "lean").mkdir(parents=True)
        (root / "verify" / "lean" / "A.lean").write_text("theorem t : True := trivial\n")
        return root

    def write_safety(self, root: pathlib.Path, ops: str = "await:1, export:1, member-call:1, new:1, throw:1", proofs: str = "[FV] `verify/lean/A.lean`; [TEST] `src/a.spec.ts`; [ARG]", argument: str = "Rejects a missing argument before the only suspension point.", fv: str = "1 / 1", extra_rows: str = "") -> None:
        (root / "SAFETY.md").write_text(
            f"{SUMMARY_START}\n| Metric | Count |\n| --- | ---: |\n"
            "| Production source files scanned | **1** |\n| Audited `(file, scope)` entries | **1** |\n"
            f"| Tracked safety-relevant operations | **5** |\n| Scopes backed by `[FV]` | **{fv}** |\n"
            "| Scopes backed by `[FUZZ]` | **0 / 1** |\n| Scopes backed by `[TEST]` | **1 / 1** |\n"
            "| Scopes backed by `[ARG]` | **1 / 1** |\n| `any` types | **0** |\n| Type casts | **0** |\n"
            f"| Checker suppressions | **0** |\n{SUMMARY_END}\n{REGISTRY_START}\n"
            "| File | Scope | Ops | Proofs | Safety Argument |\n| --- | --- | --- | --- | --- |\n"
            f"| `src/a.js` | `f` | `{ops}` | {proofs} | {argument} |\n{extra_rows}{REGISTRY_END}\n"
        )

    def errors_for(self, **kwargs: str) -> List[str]:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.make_repo(tmp)
            self.write_safety(root, **kwargs)
            return check(root)[0]

    def test_complete_registry_passes(self) -> None:
        self.assertEqual(self.errors_for(), [])

    def test_duplicate_artifacts_do_not_count_as_extra_evidence(self) -> None:
        errors = self.errors_for(proofs="[FV] `verify/lean/A.lean`, `verify/lean/A.lean`; [TEST] `src/a.spec.ts`; [ARG]")
        self.assertTrue(any("duplicate [FV] artifact" in e for e in errors), errors)

    def test_operation_drift_fails(self) -> None:
        self.assertTrue(any("operation drift" in e for e in self.errors_for(ops="await:1, export:1, member-call:1, new:1")))

    def test_new_operation_in_source_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.make_repo(tmp)
            self.write_safety(root)
            source = root / "src" / "a.js"
            source.write_text(source.read_text().replace("return await x.go()", "await x.ready()\n\treturn await x.go()"))
            self.assertTrue(any("operation drift" in e for e in check(root)[0]))

    def test_new_scope_in_source_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.make_repo(tmp)
            self.write_safety(root)
            (root / "src" / "b.ts").write_text("export const g = (x: any) => x\n")
            errors = check(root)[0]
            self.assertTrue(any("unaudited scope src/b.ts :: g" in e for e in errors))
            self.assertTrue(any("summary drift" in e for e in errors))

    def test_stale_and_duplicate_entries_fail(self) -> None:
        row = "| `src/a.js` | `gone` | `throw:1` | [TEST] `src/a.spec.ts`; [ARG] | Describes a function that no longer exists here. |\n"
        self.assertTrue(any("stale registry entry" in e for e in self.errors_for(extra_rows=row)))
        dup = "| `src/a.js` | `f` | `throw:1` | [TEST] `src/a.spec.ts`; [ARG] | A second row for the same audited scope. |\n"
        self.assertTrue(any("duplicate registry entry" in e for e in self.errors_for(extra_rows=dup)))

    def test_missing_artifact_and_wrong_tier_fail(self) -> None:
        self.assertTrue(any("does not exist" in e for e in self.errors_for(proofs="[FV] `verify/lean/Missing.lean`; [ARG]")))
        self.assertTrue(any("not a valid [FV]" in e for e in self.errors_for(proofs="[FV] `src/a.spec.ts`; [ARG]", fv="1 / 1")))
        self.assertTrue(any("at least one" in e for e in self.errors_for(proofs="[ARG]", fv="0 / 1")))
        self.assertTrue(any("missing mandatory [ARG]" in e for e in self.errors_for(proofs="[FV] `verify/lean/A.lean`; [TEST] `src/a.spec.ts`")))

    def test_placeholder_or_short_argument_fails(self) -> None:
        self.assertTrue(any("safety argument" in e for e in self.errors_for(argument="Safe.")))
        self.assertTrue(any("safety argument" in e for e in self.errors_for(argument="TODO: explain why this function is safe to call.")))

    def test_summary_drift_fails(self) -> None:
        self.assertTrue(any("summary drift" in e for e in self.errors_for(fv="0 / 1")))

    def test_missing_markers_fail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.make_repo(tmp)
            (root / "SAFETY.md").write_text("# no markers\n")
            self.assertTrue(any("marker pair" in e for e in check(root)[0]))
            (root / "SAFETY.md").unlink()
            self.assertEqual(check(root)[0], ["SAFETY.md is missing"])


def run_self_test() -> int:
    suite = unittest.TestSuite()
    loader = unittest.defaultTestLoader
    suite.addTests(loader.loadTestsFromTestCase(ScannerTests))
    suite.addTests(loader.loadTestsFromTestCase(RegistryTests))
    result = unittest.TextTestRunner(verbosity=1).run(suite)
    return 0 if result.wasSuccessful() else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stats", action="store_true", help="print coverage and proof-tier statistics")
    ap.add_argument("--dump-json", action="store_true", help="dump the scanned inventory as JSON and exit 0")
    ap.add_argument("--self-test", action="store_true", help="run embedded regression tests")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()
    if args.dump_json:
        inventory, files = scan_repo(REPO_ROOT)
        print(
            json.dumps(
                {
                    "files": files,
                    "scopes": [
                        {"file": file, "scope": scope, "ops": kinds, "signature": signature(kinds)}
                        for (file, scope), kinds in sorted(inventory.items())
                    ],
                },
                indent=2,
            )
        )
        return 0

    errors, stats = check(REPO_ROOT)
    if args.stats and stats:
        tiers = stats["tier_counts"]
        total = stats["scopes"]
        print(f"production files scanned:      {stats['files_scanned']} ({stats['files_with_operations']} with operations)")
        print(f"audited (file, scope) entries: {stats['registry_entries']} of {total} scanned scopes")
        print(f"tracked operations:            {stats['operations']}")
        for kind, count in stats["operation_kinds"].items():  # type: ignore[union-attr]
            print(f"  {kind:13} {count}")
        for tier in TIERS:
            print(f"[{tier}] scopes: {tiers[tier]} / {total}")  # type: ignore[index]
        print(f"distinct proof artifacts referenced: {stats['artifacts_referenced']}")
    if errors:
        for err in errors:
            print(f"error: {err}", file=sys.stderr)
        print(f"FAIL: {len(errors)} safety audit error(s)", file=sys.stderr)
        return 1
    print(f"safety audit ok: {stats['registry_entries']} entries, {stats['operations']} operations, 0 drift")
    return 0


if __name__ == "__main__":
    sys.exit(main())
