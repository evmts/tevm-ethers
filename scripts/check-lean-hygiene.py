#!/usr/bin/env python3
"""Comment- and string-aware Lean 4 proof hygiene linter for verify/lean/.

    python3 scripts/check-lean-hygiene.py           # exit 0 or 1
    python3 scripts/check-lean-hygiene.py --stats   # per-module theorem counts
    python3 scripts/check-lean-hygiene.py --self-test  # run embedded regression tests

Fails on any proof-soundness bypass in a tracked Lean module (`sorry`, `admit`,
`axiom`, `native_decide`, `implemented_by`) and on any theorem in
`TevmEthersVerify/` that is not closed by a matching `#audit_proof` line.
Mentions inside comments and string literals are ignored.
"""

from __future__ import annotations

import argparse
import pathlib
import re
import sys
import unittest
from typing import List

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
LEAN_ROOT = REPO_ROOT / "verify" / "lean"

RULES = (
    ("sorry", re.compile(r"\bsorry\b")),
    ("admit", re.compile(r"\badmit\b")),
    # `axiom` and `theorem` are reserved words, so any use declares one, whatever
    # attributes and modifiers precede it.
    ("axiom", re.compile(r"\baxiom\b")),
    ("native_decide", re.compile(r"\bnative_decide\b")),
    ("implemented_by", re.compile(r"\bimplemented_by\b")),
)

THEOREM = re.compile(r"\btheorem\s+([^\s:({\[]+)")
AUDIT = re.compile(r"^\s*#audit_proof\s+(\S+)", re.M)
# `'"'` and `'\\''` are characters, not the start of a string. A prime can also end a name.
CHAR = re.compile(r"(?<![\w'!?])'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)|[^\\'\n])'")


def strip(text: str) -> str:
    """Blank nested block comments, line comments, strings, and characters; keep every newline."""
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
            out.append("\n" * text.count("\n", i, j))
            i = j + 1
        elif char := CHAR.match(text, i):
            i = char.end()
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


class HygieneTests(unittest.TestCase):
    def forbidden(self, code: str) -> List[str]:
        return [rule for line in strip(code).splitlines() for rule, pattern in RULES if pattern.search(line)]

    def test_axiom_is_found_behind_attributes_and_modifiers(self) -> None:
        for prefix in ("", "private ", "@[simp] ", "@[simp] private ", "unsafe ", "open Nat in "):
            self.assertEqual(self.forbidden(f"{prefix}axiom bad : False\n"), ["axiom"], prefix)
        self.assertEqual(self.forbidden("#print axioms good\n-- axiom\n/- axiom -/\n"), [])

    def test_theorem_is_found_behind_attributes_and_modifiers(self) -> None:
        for prefix in ("", "private ", "protected ", "@[simp] ", "@[simp,\n  grind] "):
            self.assertEqual(THEOREM.findall(f"{prefix}theorem hidden (n : Nat) : n = n := rfl\n"), ["hidden"], prefix)

    def test_names_keep_every_component(self) -> None:
        self.assertEqual(THEOREM.findall("theorem Foo.a : True := trivial\ntheorem Foo.b' : True := trivial\n"), ["Foo.a", "Foo.b'"])
        self.assertEqual(AUDIT.findall("#audit_proof Foo.a\n"), ["Foo.a"])

    def test_a_quote_character_does_not_open_a_string(self) -> None:
        for char in ("'\"'", "'\\\"'", "'\\''", "'\\\\'", "'\\x22'"):
            self.assertEqual(self.forbidden(f"def q := {char}\ntheorem t : False := sorry\n"), ["sorry"], char)
        self.assertEqual(strip("def h' := x' + y'"), "def h' := x' + y'")

    def test_a_string_keeps_its_newlines(self) -> None:
        self.assertEqual(strip('def s := "a\nsorry"\nsorry').count("\n"), 2)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stats", action="store_true", help="print per-module theorem and audit counts")
    ap.add_argument("--self-test", action="store_true", help="run embedded regression tests")
    args = ap.parse_args()
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(HygieneTests)
        return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1

    files = sorted(p for p in LEAN_ROOT.rglob("*.lean") if ".lake" not in p.parts)
    if not files:
        print("FAIL: no Lean modules found under verify/lean", file=sys.stderr)
        return 1
    errors: List[str] = []
    theorems = audits = guards = 0
    for path in files:
        rel = path.relative_to(REPO_ROOT).as_posix()
        code = strip(path.read_text())
        for lineno, line in enumerate(code.splitlines(), 1):
            for rule, pattern in RULES:
                if pattern.search(line):
                    errors.append(f"{rel}:{lineno}: `{rule}` is forbidden in verified Lean modules")
        declared = THEOREM.findall(code)
        audited = AUDIT.findall(code)
        n_guards = len(re.findall(r"^\s*#guard\b", code, re.M))
        if "TevmEthersVerify" in path.parts:
            for name in declared:
                if name not in audited:
                    errors.append(f"{rel}: theorem `{name}` has no #audit_proof")
            for name in audited:
                if name not in declared:
                    errors.append(f"{rel}: #audit_proof `{name}` names no theorem in this module")
        elif declared:
            errors.append(f"{rel}: theorems belong in TevmEthersVerify/, where #audit_proof is enforced")
        theorems += len(declared)
        audits += len(audited)
        guards += n_guards
        if args.stats:
            print(f"{rel}: {len(declared)} theorems, {len(audited)} #audit_proof, {n_guards} #guard")
    if errors:
        for err in errors:
            print(f"error: {err}", file=sys.stderr)
        print(f"FAIL: {len(errors)} Lean hygiene error(s)", file=sys.stderr)
        return 1
    print(f"lean hygiene ok: {len(files)} modules, {theorems} theorems, {audits} #audit_proof, {guards} #guard, 0 bypasses")
    return 0


if __name__ == "__main__":
    sys.exit(main())
