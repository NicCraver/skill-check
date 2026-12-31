#!/usr/bin/env python3
"""Reference (pre-optimization) scanner, frozen verbatim from origin/main.

Used ONLY by the test-suite as a behavioural oracle: the production
`scripts/skill_check.py` must produce byte-identical findings to this module on
every fixture and corpus file. Do not "improve" this file — its slowness is the
point. If a detection rule intentionally changes behaviour, update this oracle in
the same commit and say so in the test.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

RULES_PATH = Path(__file__).resolve().parent.parent / "rules.json"
with RULES_PATH.open("r", encoding="utf-8") as _rf:
    RULES = json.load(_rf)

HIGH = RULES["severities"]["HIGH"]
MED = RULES["severities"]["MED"]
LOW = RULES["severities"]["LOW"]


def _compile_ranges(ranges: list[list[str]]) -> re.Pattern:
    parts = []
    for start_hex, end_hex in ranges:
        start = chr(int(start_hex, 16))
        end = chr(int(end_hex, 16))
        parts.append(start if start == end else f"{start}-{end}")
    return re.compile("[" + "".join(parts) + "]")


def _to_rule_tuples(items: list[dict]) -> list[tuple[str, str, str, str]]:
    out = []
    for r in items:
        pat = ("CS:" + r["pattern"]) if r.get("caseSensitive") else r["pattern"]
        out.append((r["severity"], r["category"], r["message"], pat))
    return out


# ---------- 规则（从 rules.json 加载，与网页版共用） ----------
# (等级, 类别, 说明, 正则)
CODE_RULES = _to_rule_tuples(RULES["codeRules"])
PROMPT_RULES = _to_rule_tuples(RULES["promptRules"])

BAD_EXT = RULES["badExt"]
SCRIPT_EXT = set(RULES["scriptExt"])
DOC_EXT = set(RULES["docExt"])
BINARY_MEDIA_EXT = tuple(RULES["binaryMediaExt"])
ALLOWED_HIDDEN = set(RULES["allowedHidden"])
IGNORED_FILES = set(RULES["ignoredFiles"])
SKIP_DIRS = set(RULES["skipDirs"])

INVISIBLE = _compile_ranges(RULES["invisibleRanges"])
# 双向控制符和 Unicode 标签字符几乎只用来藏字；零宽空格偶尔是复制粘贴带进来的
STRONG_INVISIBLE = _compile_ranges(RULES["strongInvisibleRanges"])
# 提到攻击手法是为了提醒 AI 提防（加引号、说 flag/当数据/例如）
MENTION = re.compile(RULES["patterns"]["mention"], re.I)
NEGATED = re.compile(RULES["patterns"]["negated"], re.I)
LONG_B64 = re.compile(RULES["patterns"]["longB64"])
LONG_HEX = re.compile(RULES["patterns"]["longHex"])
HTML_COMMENT = re.compile(RULES["patterns"]["htmlComment"], re.S)
ALLOWED_TOOLS_WILDCARD = re.compile(RULES["patterns"]["allowedToolsWildcard"])
B64_SAFE_CONTEXT = re.compile(RULES["patterns"]["b64SafeContext"])
MAX_FILE = RULES["maxFileBytes"]
REPO_CHECKS = RULES["repoChecks"]


def finding(sev, cat, msg, path=None, line=None, snippet=None):
    return {"等级": sev, "类别": cat, "说明": msg, "文件": path, "行": line,
            "片段": (snippet or "").strip()[:160] or None}


def reference_scan_text(text: str, rel: str, name: str):
    out = []
    # 超长行只看前 5000 字符，免得正则卡死
    lines = [ln[:5000] for ln in text.splitlines()]
    suffix = Path(name).suffix
    is_doc = suffix in DOC_EXT or name == "skill.md"
    # 隐形字符
    for i, ln in enumerate(lines, 1):
        hits = INVISIBLE.findall(ln)
        if hits:
            codes = ",".join(sorted({f"U+{ord(c):04X}" for c in hits}))
            sev = HIGH if (is_doc and STRONG_INVISIBLE.search(ln)) else MED
            out.append(finding(sev, "隐藏内容", f"有看不见的字符（{codes}），可能藏了给 AI 看的指令", rel, i, ln.encode("unicode_escape").decode()[:160]))
            break
    # 长编码串 / 超长行
    for i, ln in enumerate(lines, 1):
        if LONG_B64.search(ln) and not B64_SAFE_CONTEXT.search(ln):
            out.append(finding(MED, "混淆", "很长的 base64 串，可能藏了代码", rel, i, ln[:120]))
            break
    for i, ln in enumerate(lines, 1):
        if LONG_HEX.search(ln):
            out.append(finding(MED, "混淆", "很长的十六进制串", rel, i, ln[:120]))
            break
    if suffix in SCRIPT_EXT and any(len(ln) > 2000 for ln in text.splitlines()) and not name.endswith(".min.js"):
        out.append(finding(MED, "混淆", "脚本里有超过 2000 字符的一行，像被压缩/混淆过", rel))
    # Markdown 注释里藏话
    if is_doc:
        # 代码块里的注释是示例（比如 Vue 模板），先洗掉，行号不变
        prose = re.sub(r"```.*?```", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
        for m in HTML_COMMENT.finditer(prose):
            body = m.group(1).strip()
            if len(body) > 40 and re.search(r"[a-zA-Z\u4e00-\u9fff]{3,}", body):
                ln = prose[:m.start()].count("\n") + 1
                out.append(finding(MED, "隐藏内容", "Markdown 注释里有一段话（渲染出来看不到，AI 能看到）", rel, ln, body[:160]))
    rules = CODE_RULES + (PROMPT_RULES if is_doc else [])
    is_script = suffix in SCRIPT_EXT
    for sev, cat, msg, pat in rules:
        rx = re.compile(pat[3:]) if pat.startswith("CS:") else re.compile(pat, re.I)
        hit = None
        for i, ln in enumerate(lines, 1):
            if rx.search(ln):
                if cat == "提示词注入" and msg.startswith("要 AI 不经确认") and NEGATED.search(ln):
                    continue  # “别不问就装”是正经提醒
                comment = is_script and re.match(r"\s*(#|//|\*|/\*|--|REM\b|::)", ln, re.I)
                comment = comment or (cat == "提示词注入" and MENTION.search(ln))
                if not comment:
                    hit = (i, ln, False)
                    break
                hit = hit or (i, ln, True)
        if not hit:
            continue
        i, ln, comment = hit
        s = sev
        # 只出现在脚本注释里，或是在提醒 AI 提防这类话，降一级
        if comment:
            s = MED if sev == HIGH else LOW
        # 参考文档（不是 SKILL.md）里的命令示例，高危降一级；SKILL.md 是 AI 一定会读的，不降
        if is_doc and name != "skill.md" and cat in ("远程执行", "提示词注入") and s == HIGH:
            s = MED
        # 说明文档里提到普通命令，降一级（很多正常 skill 会写安装说明）
        if is_doc and cat not in ("提示词注入", "隐藏内容", "外发", "偷数据", "远程执行") and sev == MED:
            s = LOW
        out.append(finding(s, cat, msg + ("（像是在举例或写在注释里）" if comment else ""), rel, i, ln))
    return out


