"""Scanner behaviour: every fixture must produce exactly the pinned findings with the
optimized scanner, and the optimized scanner must agree with the frozen pre-optimization
oracle on every fixture and on thousands of random mutants of them."""
from __future__ import annotations

import random
import unittest

import fixtures as F
from reference_scanner import reference_scan_text
from scripts import skill_check as sc


def triplets(findings):
    return sorted(((f["等级"], f["类别"], f["行"]) for f in findings), key=F.sort_key)


def gate_accepts_every_regex_hit(text: str, rel: str, name: str) -> list[str]:
    """Direct soundness check of the pre-filter: for every rule, every line the regex
    matches must be among the rule's candidate lines."""
    problems = []
    raw_lines = text.splitlines()
    lines = raw_lines if max(map(len, raw_lines), default=0) <= 5000 else [ln[:5000] for ln in raw_lines]
    suffix = sc.Path(name).suffix
    is_doc = suffix in sc.DOC_EXT or name == "skill.md"
    folded = sc._fold_case(text)
    if len(folded) != len(text):
        return ["fold not length preserving"]
    gate = sc._Gate(text, folded, raw_lines, set(text))
    for sev, cat, msg, rx, clauses, ci in sc.CODE_RULES + (sc.PROMPT_RULES if is_doc else []):
        if clauses is None:
            continue
        cand = set(gate.candidate_lines(clauses, ci))
        for i, ln in enumerate(lines, 1):
            if rx.search(ln) and i not in cand:
                problems.append(f"{msg!r} matches line {i} but gate excluded it: {ln[:80]!r}")
    return problems


def mutate(rng: random.Random, text: str) -> str:
    pool = list("abcdehilmnorstuwxyzABCDEHI LMNORSTUW0123456789_-./|\\$%@#'\"`()[]{}:;,=+*<>!?~^") + list("中文忽略不要悄悄静默执行") + [
        "\u0130", "\u0131", "\u017f", "\u200b", "\u202e", "\ufeff", "\uff29", "\u03c3", "\u00df", "\u0307"]
    seps = ["\n", "\r\n", "\r", "\u2028", "\x85", "\x0b"]
    n = len(text)
    for _ in range(rng.randint(1, 4)):
        op = rng.random()
        pos = rng.randint(0, n)
        if op < 0.30:  # insert junk / confusable / separator
            text = text[:pos] + rng.choice(pool + seps if rng.random() < 0.15 else pool) + text[pos:]
        elif op < 0.45 and n:  # delete
            k = rng.randint(1, 3)
            text = text[:pos] + text[pos + k:]
        elif op < 0.60 and n:  # replace
            text = text[:pos] + rng.choice(pool) + text[pos + 1:]
        elif op < 0.75:  # case-flip a run
            k = rng.randint(1, 8)
            seg = text[pos:pos + k]
            text = text[:pos] + (seg.upper() if rng.random() < 0.5 else seg.lower()) + text[pos + k:]
        elif op < 0.85:  # duplicate / insert a whole line
            lines = text.split("\n")
            if lines:
                j = rng.randrange(len(lines))
                lines.insert(j, rng.choice(["# ", "// ", "", "x = 1"]) + lines[j])
            text = "\n".join(lines)
        else:  # long filler (stresses the 5000-char truncation and line-start bookkeeping)
            text = text[:pos] + rng.choice(["x", "a", "0", " "]) * rng.randint(1, 6000) + text[pos:]
    return text


class ScannerFixtures(unittest.TestCase):
    def test_every_fixture_matches_pinned_expectations(self):
        for c in F.ALL_CASES:
            with self.subTest(case=c.label):
                got = triplets(sc.scan_text(c.text, c.filename, c.filename.lower()))
                self.assertEqual(got, sorted(c.expect, key=F.sort_key))

    def test_every_rule_has_a_positive_fixture(self):
        seen = set()
        for c in F.ALL_CASES:
            for f in reference_scan_text(c.text, c.filename, c.filename.lower()):
                seen.add(f["说明"].replace("（像是在举例或写在注释里）", ""))
        missing = [r[2] for r in sc.CODE_RULES + sc.PROMPT_RULES if r[2] not in seen]
        self.assertEqual(missing, [], "rules without any positive fixture")

    def test_optimized_equals_reference_on_fixtures(self):
        for c in F.ALL_CASES:
            with self.subTest(case=c.label):
                self.assertEqual(sc.scan_text(c.text, c.filename, c.filename.lower()),
                                 reference_scan_text(c.text, c.filename, c.filename.lower()))

    def test_gate_accepts_every_regex_hit_on_fixtures(self):
        for c in F.ALL_CASES:
            with self.subTest(case=c.label):
                self.assertEqual(gate_accepts_every_regex_hit(c.text, c.filename, c.filename.lower()), [])

    def test_every_rule_got_a_prefilter(self):
        # 没推出预过滤不会漏报，但说明规则改了写法、预过滤失效了，性能会退回原点
        self.assertEqual([r[2] for r in sc.CODE_RULES + sc.PROMPT_RULES if r[4] is None], [])


class ScannerMutationFuzz(unittest.TestCase):
    """Random mutants of the fixtures: optimized == reference, and the pre-filter never
    excludes a line the rule regex actually matches."""

    def test_mutants(self):
        rng = random.Random(20261231)
        names = [c.filename for c in F.ALL_CASES]
        checked = hits = 0
        for seed in F.FUZZ_SEEDS:
            for _ in range(12):
                text = mutate(rng, seed)
                name = rng.choice(names)
                with self.subTest(seed=seed[:40], name=name, text=text[:120]):
                    self.assertEqual(sc.scan_text(text, name, name.lower()), reference_scan_text(text, name, name.lower()))
                    problems = gate_accepts_every_regex_hit(text, name, name.lower())
                    self.assertEqual(problems, [])
                checked += 1
        # sanity: the mutants must still contain plenty of rule hits, otherwise the fuzz proves nothing
        self.assertGreater(checked, 3000)


class GateInternals(unittest.TestCase):
    def test_line_starts_match_splitlines(self):
        rng = random.Random(7)
        seps = ["\n", "\r\n", "\r", "\v", "\f", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029"]
        for _ in range(300):
            text = "".join(rng.choice(["ab", "中文", "x" * rng.randint(0, 5), ""]) + rng.choice(seps + ["\n"]) for _ in range(rng.randint(0, 12)))
            for variant in (text, text.rstrip("".join(seps)), text + "\r\n"):
                raw_lines = variant.splitlines()
                gate = sc._Gate(variant, sc._fold_case(variant), raw_lines, set(variant))
                pos, expected = 0, []
                for ln in raw_lines:
                    expected.append(pos)
                    pos += len(ln)
                    if pos < len(variant):
                        pos += 2 if variant[pos:pos + 2] == "\r\n" else 1
                self.assertEqual(gate.starts, expected, repr(variant[:80]))
                for i, ln in enumerate(raw_lines):
                    self.assertEqual(variant[gate.starts[i]:gate.starts[i] + gate.lens[i]], ln)

    def test_fold_case_preserves_length_and_lines(self):
        rng = random.Random(11)
        alphabet = [chr(cp) for cp in (0x130, 0x131, 0x17f, 0x49, 0x4b, 0x61, 0x73, 0xdf, 0x1e9e, 0x3a3, 0x3c2, 0x212a, 0x4e2d, 0xa, 0xd, 0x2028, 0x85, 0x20, 0x2e)]
        for _ in range(200):
            text = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 60)))
            folded = sc._fold_case(text)
            self.assertEqual(len(folded), len(text))
            self.assertEqual(len(folded.splitlines()), len(text.splitlines()))

    def test_required_literals_fails_closed(self):
        # 推不出字面量的写法必须返回 None（退回全扫），而不是返回一个可能漏的子句
        self.assertIsNone(sc._required_literals(r"\d+", True))
        self.assertIsNone(sc._required_literals(r"[a-z]+x?", True))
        self.assertIsNone(sc._required_literals(r"(Σ|σ)", True))  # cased non-ASCII literal
        self.assertIsNone(sc._required_literals(r"(?i:abc)", False))  # inline flag in a case-sensitive rule
        self.assertIsNone(sc._required_literals(r"a\nb", True))  # literal containing a line break
        self.assertEqual(sc._required_literals(r"(foo|bar)\d*", True), (("bar",), ("foo",)))
        self.assertEqual(sc._required_literals(r"-(e|en|enc)", True), (("-e",),))
        self.assertEqual(set(sc._required_literals(r"ab+c", True)[0]), {"a", "b", "c"})  # b+ 不和相邻字面量合并
        self.assertEqual(set(sc._required_literals(r"ab{0,3}c", True)[0]), {"a", "c"})  # b{0,3} 可选
        self.assertEqual(set(sc._required_literals(r"x(?:y|)z", True)[0]), {"x", "z"})  # 可选的 y 不构成要求
        self.assertEqual(sc._required_literals(r"cat|category", True), (("cat",),))  # prefix subsumes
        self.assertEqual(sc._required_literals(r"[a]bc", True), (("abc",),))


if __name__ == "__main__":
    unittest.main()
