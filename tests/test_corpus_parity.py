"""Opt-in whole-corpus parity (slow: the frozen oracle takes ~30 s per 27 MB).

    SKILL_CHECK_CORPUS_DIR=/path/to/dir/of/skills python3 -m unittest tests.test_corpus_parity

For every skill directory under SKILL_CHECK_CORPUS_DIR the full pipeline (scan() +
frontmatter_checks + sort + verdict) is run twice: once with the optimized scanner and once
with scan_text swapped for the frozen pre-optimization oracle. Reports must be identical.
"""
from __future__ import annotations

import os
import unittest
from pathlib import Path

from reference_scanner import reference_scan_text
from scripts import skill_check as sc

CORPUS = os.environ.get("SKILL_CHECK_CORPUS_DIR")


def run_skill(root: Path):
    findings, files = sc.scan(root, root)
    findings += sc.frontmatter_checks(root, root)
    findings.sort(key=lambda f: (sc.SEV_ORDER[f["等级"]], f["文件"] or ""))
    return {"findings": findings, "files": files, "verdict": sc.verdict(findings)}


@unittest.skipUnless(CORPUS, "set SKILL_CHECK_CORPUS_DIR to a directory of skills to run")
class CorpusParity(unittest.TestCase):
    def test_whole_corpus(self):
        roots = sorted(p for p in Path(CORPUS).iterdir() if p.is_dir())
        self.assertTrue(roots)
        optimized, reference = sc.scan_text, reference_scan_text
        try:
            mismatched = []
            for root in roots:
                sc.scan_text = optimized
                new = run_skill(root)
                sc.scan_text = reference
                old = run_skill(root)
                if new != old:
                    mismatched.append(root.name)
                    for a, b in zip(new["findings"], old["findings"]):
                        if a != b:
                            print(f"[{root.name}] new: {a}\n[{root.name}] ref: {b}")
                            break
            self.assertEqual(mismatched, [])
        finally:
            sc.scan_text = optimized


if __name__ == "__main__":
    unittest.main()
