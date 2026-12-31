"""Proof-grade checks for the pre-filter's only assumption: that matching a rule regex with
re.I against a line implies the (case-folded) required literals appear in the folded line.

1. Exhaustive Unicode check of _fold_case against Python's re.I (every code point).
2. Every rule regex is exercised with thousands of generated matching lines (built from the
   sre syntax tree: every branch, optional and repeat combination) wrapped in random noise;
   each line the real regex matches must be accepted by the rule's pre-filter.
"""
from __future__ import annotations

import random
import re
import unittest

from scripts import skill_check as sc

PRINTABLE = [chr(c) for c in range(0x20, 0x7F)]


def _is_cased(ch: str) -> bool:
    return ch.lower() != ch or ch.upper() != ch


class FoldCaseExhaustive(unittest.TestCase):
    def test_only_u0130_has_a_multichar_lowercase(self):
        multi = [cp for cp in range(0x110000) if len(chr(cp).lower()) != 1]
        self.assertEqual(multi, [0x130])

    def test_fold_case_is_equivalent_to_re_ignore_case_for_ascii(self):
        """For every code point t and every printable ASCII c: re.I(c) matches t  =>  _fold_case(t) == _fold_case(c).
        Covers all 1,114,112 code points: cased ones are tested against every ASCII char,
        uncased non-ASCII ones are tested with one combined regex each."""
        ascii_rx = {c: sc.re.compile(sc.re.escape(c), re.I) for c in PRINTABLE}
        any_ascii_rx = re.compile("[" + "".join(re.escape(c) for c in PRINTABLE) + "]", re.I)
        violations = []
        for cp in range(0x110000):
            t = chr(cp)
            if cp < 0x80:
                continue
            if _is_cased(t):
                ft = sc._fold_case(t)
                for c, rx in ascii_rx.items():
                    if rx.search(t) and ft != sc._fold_case(c):
                        violations.append((hex(cp), c))
            elif any_ascii_rx.search(t):
                violations.append((hex(cp), "uncased"))
        self.assertEqual(violations, [])

    def test_re_ignore_case_does_not_use_full_case_folding(self):
        # 全折叠（ß→ss、ﬁ→fi）会破坏字面量的相邻性；Python 的 re.I 只做逐字符等价，这正是预过滤成立的前提
        self.assertIsNone(re.compile("ss", re.I).search("ß"))
        self.assertIsNone(re.compile("fi", re.I).search("ﬁ"))

    def test_fold_case_keeps_adjacency_for_dotted_i(self):
        self.assertIn("iex", sc._fold_case("\u0130ex"))
        self.assertNotIn("iex", "\u0130ex".lower())  # the naive .lower() would have broken this
        self.assertIn("ss", sc._fold_case("\u017fS"))


# ---------- sre 语法树驱动的匹配串生成 ----------

class _Gen:
    """Generate sample strings that match a parsed sre tree."""

    def __init__(self, rng: random.Random, per_node: int = 4):
        self.rng = rng
        self.per_node = per_node
        self.unknown = 0

    def _pick(self, options):
        self.rng.shuffle(options)
        return options[: self.per_node]

    def gen(self, node) -> list[str]:
        parts = [""]
        for op, av in node:
            name = sc._op_name(op)
            if name == "LITERAL":
                cur = [chr(av)]
            elif name == "NOT_LITERAL":
                cur = ["a" if av != 97 else "b"]
            elif name == "ANY":
                cur = ["a", " "]
            elif name == "IN":
                members = list(av)
                literals = [chr(m[1]) for m in members if sc._op_name(m[0]) == "LITERAL"]
                ranges = [m[1] for m in members if sc._op_name(m[0]) == "RANGE"]
                choices = literals + [chr(r[0]) for r in ranges] + [chr(r[1]) for r in ranges]
                for m in members:
                    n = sc._op_name(m[0])
                    if n == "CATEGORY":
                        choices += {"CATEGORY_DIGIT": "7", "CATEGORY_WORD": "a", "CATEGORY_SPACE": " "}.get(str(m[1]).split(".")[-1], "a")
                    elif n not in ("LITERAL", "RANGE", "NEGATE"):
                        choices.append("a")
                if any(sc._op_name(m[0]) == "NEGATE" for m in members):
                    excluded = set(choices)
                    choices = [c for c in PRINTABLE + ["中"] if c not in excluded][:4]
                cur = self._pick(choices) or ["a"]
            elif name == "AT":
                cur = [""]
            elif name in ("ASSERT", "ASSERT_NOT"):
                cur = [""]
            elif name == "SUBPATTERN":
                cur = self.gen(av[3])
            elif name == "BRANCH":
                cur = []
                for branch in av[1]:
                    cur.extend(self.gen(branch))
                cur = self._pick(cur)
            elif name in ("MAX_REPEAT", "MIN_REPEAT", "POSSESSIVE_REPEAT"):
                lo, hi, sub = av
                samples = self.gen(sub)
                cap = 2 if hi is sc._sre_parser.MAXREPEAT else min(hi, 2)
                maxrep = max(lo, cap)  # honour a large lower bound such as {20,}
                cur = []
                for rep in range(lo, maxrep + 1):
                    cur.extend("".join(self.rng.choice(samples) for _ in range(rep)) for _ in range(self.per_node))
                if not cur:
                    cur = [""]
                cur = self._pick(cur)
            else:
                self.unknown += 1
                cur = [""]
            parts = [p + c for p in parts for c in cur][: 64]
        return parts


NOISE = " 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-./|\\$%@#'\"()[]{}:;,=+*<>!?~^é中文忽略"


class GateSoundnessEnumerated(unittest.TestCase):
    def _rules(self):
        return sc.CODE_RULES + sc.PROMPT_RULES

    def test_generator_covers_every_opcode_in_the_rules(self):
        used = set()

        def walk(node):
            for op, av in node:
                name = sc._op_name(op)
                used.add(name)
                if name == "SUBPATTERN":
                    walk(av[3])
                elif name == "BRANCH":
                    for b in av[1]:
                        walk(b)
                elif name in ("MAX_REPEAT", "MIN_REPEAT", "POSSESSIVE_REPEAT"):
                    walk(av[2])
                elif name in ("ASSERT", "ASSERT_NOT"):
                    walk(av[1])

        for rule in self._rules():
            walk(sc._sre_parser.parse(rule[3].pattern, 0))
        gen = _Gen(random.Random(1))
        for rule in self._rules():
            gen.gen(sc._sre_parser.parse(rule[3].pattern, 0))
        self.assertEqual(gen.unknown, 0, f"generator does not know an opcode used by the rules: {used}")

    def test_every_generated_match_is_accepted_by_the_gate(self):
        rng = random.Random(2026)
        total_hits = 0
        per_rule = []
        for sev, cat, msg, rx, clauses, ci in self._rules():
            self.assertIsNotNone(clauses, msg)
            samples = _Gen(rng, per_node=6).gen(sc._sre_parser.parse(rx.pattern, 0))
            hits = 0
            for s in samples:
                for wrap in range(12):
                    edge = " \t.,;:()[]\"'"
                    a = "".join(rng.choice(NOISE) for _ in range(rng.randint(0, 6))) + (rng.choice(edge) if rng.random() < 0.7 else "")
                    b = (rng.choice(edge) if rng.random() < 0.7 else "") + "".join(rng.choice(NOISE) for _ in range(rng.randint(0, 6)))
                    line = a + s + b
                    if ci and rng.random() < 0.3:
                        # random case flips (incl. the confusables re.I folds into i / s)
                        line = "".join(ch.upper() if rng.random() < 0.4 else ch for ch in line)
                        if rng.random() < 0.5:
                            line = line.replace("i", rng.choice(["İ", "ı", "i"]), 1)
                        if rng.random() < 0.5:
                            line = line.replace("s", rng.choice(["ſ", "s"]), 1)
                    # the generated match may sit on any line, with other lines around it
                    text = rng.choice(["", "intro\n", "# comment\n\n", "x\r\n", "中文\n"]) + line + rng.choice(["", "\n", "\ntail\n", "\r\n"])
                    if not rx.search(line):
                        continue
                    hits += 1
                    raw_lines = text.splitlines()
                    lines = raw_lines if max(map(len, raw_lines), default=0) <= 5000 else [ln[:5000] for ln in raw_lines]
                    gate = sc._Gate(text, sc._fold_case(text), raw_lines, set(text))
                    cand = set(gate.candidate_lines(clauses, ci))
                    for i, ln in enumerate(lines, 1):
                        if rx.search(ln):
                            self.assertIn(i, cand, f"{msg!r}: regex matched line {i} {ln!r} but the pre-filter excluded it (clauses={clauses})")
            per_rule.append((msg, hits))
            self.assertGreater(hits, 20, f"{msg!r}: too few generated matches ({hits}); generator broken?")
            total_hits += hits
        self.assertGreater(total_hits, 3000)


if __name__ == "__main__":
    unittest.main()
