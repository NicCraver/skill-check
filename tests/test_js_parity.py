"""Cross-engine parity: the untouched browser engine (src/engine/scanner.ts, run by Node) must
produce the same findings as the optimized Python scanner on every fixture, and the five
built-in demo samples must still reach their designed verdict tone. Skipped when no capable
Node (>= 22.18, native .ts stripping + JSON import attributes) is on PATH, or when
SKILL_CHECK_SKIP_JS_PARITY is set (the Python matrix job; the web job runs it on Node 24)."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import fixtures as F
from scripts import skill_check as sc

ROOT = Path(__file__).resolve().parent.parent


def _node_ok(node: str | None) -> bool:
    if not node:
        return False
    try:
        out = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return False
    m = re.match(r"v(\d+)\.(\d+)\.(\d+)", out)
    return bool(m) and (int(m.group(1)), int(m.group(2))) >= (22, 18)


# Python re.I 把 İ(U+0130) ı(U+0131) 当作 i、ſ(U+017F) 当作 s；V8 的 /i 不带 u 标志时不会。
# 这些用例上 CLI 检出、网页版漏检，是两引擎原本就有的差异（见报告），不是本次优化引入的。
KNOWN_JS_BLIND_SPOTS = {
    "fold İEX (dotted capital I)",
    "fold İnvoke-Expressİon",
    "fold ıex (dotless i)",
    "fold ſh (long s) after pipe",
    "fold wget | baſh",
    "fold İnvoke-WebRequest|İEX",
    "fold DİSREGARD (dotted I) previous",
    "fold cs rule: İnvoke-Expression (ci rule 2) matches",
}


def norm(f):
    return {"等级": f["等级"], "类别": f["类别"], "说明": f["说明"], "文件": f["文件"], "行": f["行"], "片段": f["片段"]}


@unittest.skipUnless(
    not os.environ.get("SKILL_CHECK_SKIP_JS_PARITY") and _node_ok(shutil.which("node")),
    "Node >= 22.18 not available (or SKILL_CHECK_SKIP_JS_PARITY set; the web CI job runs this separately)",
)
class JsParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="skill-check-js-")
        fx = Path(cls.tmp) / "fixtures.json"
        fx.write_text(json.dumps([{"label": c.label, "filename": c.filename, "text": c.text} for c in F.ALL_CASES], ensure_ascii=False), encoding="utf-8")
        r = subprocess.run([shutil.which("node"), str(ROOT / "tests" / "js_parity.mjs"), str(fx)], capture_output=True, text=True, timeout=300, cwd=str(ROOT))
        if r.returncode != 0:
            raise RuntimeError(f"js_parity.mjs failed:\n{r.stderr}")
        cls.data = json.loads(r.stdout)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_fixtures_match_js_engine(self):
        by_label = {c.label: c for c in F.ALL_CASES}
        for item in self.data["fixtures"]:
            c = by_label[item["label"]]
            py = [norm(f) for f in sc.scan_text(c.text, c.filename, c.filename.lower())]
            if c.label in KNOWN_JS_BLIND_SPOTS:
                # 已知的引擎差异：V8 的 /i 不把 İ ı 当 i、ſ 当 s（Python re.I 会），所以网页版对这些混淆写法是盲的。
                # 这里把它钉死：Python 必须检出、JS 必须检不出；哪天网页版修好了，这个断言会失败，提醒把用例从名单里拿掉。
                with self.subTest(case=c.label, note="known JS blind spot"):
                    self.assertTrue(py, "Python must still detect this")
                    self.assertEqual(item["findings"], [], "JS engine now detects this: remove it from KNOWN_JS_BLIND_SPOTS")
                continue
            with self.subTest(case=c.label):
                self.assertEqual(py, item["findings"])

    def test_builtin_demo_samples(self):
        self.assertEqual(len(self.data["samples"]), 5)
        for s in self.data["samples"]:
            with self.subTest(sample=s["id"]):
                # JS 整体结论要符合样本设计（high -> 2, med -> 1）
                self.assertEqual(s["code"], 2 if s["expectedTone"] == "high" else 1, s["verdict"])
                for f in s["files"]:
                    name = f["path"].split("/")[-1]
                    py = [norm(x) for x in sc.scan_text(f["text"], f["path"], name.lower())]
                    js = next(x["findings"] for x in s["perFile"] if x["path"] == f["path"])
                    self.assertEqual(py, js, f"{s['id']}:{f['path']}")
                # 每个“高危”样本至少要有一个高危命中
                if s["expectedTone"] == "high":
                    self.assertTrue(any(f["等级"] == "高危" for f in s["allFindings"]), s["id"])


if __name__ == "__main__":
    unittest.main()
