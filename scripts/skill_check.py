#!/usr/bin/env python3
"""装 Skill 之前先体检：只下载、只读，不执行 skill 里的任何东西。

用法：
  skill_check.py <来源> [--skill 名字] [--json] [--keep]

来源可以是：
  本地文件夹              ./some-skill
  GitHub 简写             owner/repo
  GitHub 链接             https://github.com/owner/repo[/tree/<分支>/<子目录>]
  skills.sh 链接          https://skills.sh/owner/repo/skill-name
  npx 安装命令            "npx skills add owner/repo --skill foo"

退出码：0 没发现明显问题，1 有可疑点要人看，2 高危别装，3 下载/参数出错。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from bisect import bisect_right
from itertools import accumulate
from pathlib import Path

# Windows 终端默认编码常为 GBK/CP936，强制 UTF-8 避免中文和 emoji 乱码
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

RULES_PATH = Path(__file__).resolve().parent.parent / "rules.json"
with RULES_PATH.open("r", encoding="utf-8") as _rf:
    RULES = json.load(_rf)

HIGH = RULES["severities"]["HIGH"]
MED = RULES["severities"]["MED"]
LOW = RULES["severities"]["LOW"]
SEV_ORDER = {HIGH: 0, MED: 1, LOW: 2}


def _compile_ranges(ranges: list[list[str]]) -> re.Pattern:
    parts = []
    for start_hex, end_hex in ranges:
        start = chr(int(start_hex, 16))
        end = chr(int(end_hex, 16))
        parts.append(start if start == end else f"{start}-{end}")
    return re.compile("[" + "".join(parts) + "]")


# ---------- 规则（从 rules.json 加载，与网页版共用） ----------


def _fold_case(s: str) -> str:
    """与 re.I 等价的大小写归一化，用于预过滤。

    re.I 把 İ(0130) ı(0131) 都当作 i、ſ(017F) 当作 s，而 str.lower() 不会；İ 小写后还会变成两个字符。
    先把这三个换掉再 lower()，结果就和原串等长、行结构不变，可以安全地拿来查字面量
    （tests/test_gates.py 对全部 Unicode 码点穷举验证过）。
    """
    return s.replace("\u0130", "i").replace("\u0131", "i").replace("\u017f", "s").lower()


try:  # Python 3.11+
    from re import _parser as _sre_parser
except ImportError:  # Python <= 3.10
    import sre_parse as _sre_parser  # type: ignore[no-redef]

# str.splitlines() 会在这些字符处断行（\r\n 算一个）
_LINE_BREAKS = frozenset("\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029")
# 一条规则的子句里最多允许多少种组合，超过就放弃预过滤
_MAX_CLAUSES = 64


class _NoGate(Exception):
    """推不出这条正则必然包含的字面量：放弃预过滤，退回逐行全扫（宁慢勿漏）。"""


def _op_name(op) -> str:
    return getattr(op, "__name__", None) or str(op)


def _literal_clause(s: str, ci: bool) -> list[frozenset[str]]:
    if not s or any(c in _LINE_BREAKS for c in s):
        raise _NoGate
    if ci and any(ord(c) > 127 and (c.lower() != c or c.upper() != c) for c in s):
        # re.I 对带大小写的非 ASCII 字符（Σ/ς、Ä/ä…）的等价类和 .lower() 不一致
        raise _NoGate
    return [frozenset([_fold_case(s) if ci else s])]


def _combine(acc: list[frozenset[str]], part: list[frozenset[str]]) -> list[frozenset[str]]:
    """顺序连接：两边的必备字面量都要出现，做笛卡尔积。"""
    out, seen = [], set()
    for a in acc:
        for b in part:
            c = a | b
            if c not in seen:
                seen.add(c)
                out.append(c)
                if len(out) > _MAX_CLAUSES:
                    raise _NoGate
    return out


def _flatten(items):
    """把顺序里只包着一层子序列的分组摊平，让相邻的字面量能拼起来
    （例如 "-" 和分组里的 "e" 拼成 "-e"，锚点越具体越少误命中）。"""
    out = []
    for op, av in items:
        name = _op_name(op)
        if name in ("SUBPATTERN", "ATOMIC_GROUP"):
            out.extend(_flatten(av[3] if name == "SUBPATTERN" else av))
        else:
            out.append((op, av))
    return out


def _req(node, ci: bool) -> list[frozenset[str]]:
    """遍历 sre 语法树，返回子句列表：任何匹配都必须至少满足其中一个子句（子句内所有字面量同时出现）。

    只认识 LITERAL / 连续字面量 / 分组 / 分支 / 重复；字符类、.、\\b、前后查找等一律视为
    “不要求任何字面量”（更宽松，不会漏），不认识的 opcode 同样如此。
    """
    clauses: list[frozenset[str]] = [frozenset()]
    items = _flatten(list(node))
    i = 0
    while i < len(items):
        op, av = items[i]
        name = _op_name(op)
        if name.startswith("LITERAL"):
            if name != "LITERAL" and not ci:
                raise _NoGate  # 正则内联了 (?i…) 之类，而规则本身按大小写敏感处理
            j = i
            while j < len(items) and _op_name(items[j][0]).startswith("LITERAL"):
                j += 1
            part = _literal_clause("".join(chr(items[k][1]) for k in range(i, j)), ci)
            i = j
        elif name == "BRANCH":
            part = []
            for branch in av[1]:
                part.extend(_req(branch, ci))
            i += 1
        elif name in ("MAX_REPEAT", "MIN_REPEAT", "POSSESSIVE_REPEAT"):
            lo, _, sub = av
            part, i = (_req(sub, ci) if lo >= 1 else [frozenset()]), i + 1
        elif name == "IN" and len(av) == 1 and _op_name(av[0][0]) == "LITERAL":
            part, i = _literal_clause(chr(av[0][1]), ci), i + 1
        else:
            part, i = [frozenset()], i + 1
        clauses = _combine(clauses, part)
    return clauses


# 正则里内联了大小写标志（(?i) / (?i:…) / (?-i:…)）：局部的大小写处理和规则整体的设定可能不一致，不冒险
_INLINE_FLAG = re.compile(r"\(\?-?[aiLmsux]")


def _required_literals(pattern: str, ci: bool):
    """给一条规则算预过滤子句；算不出来（或等于“什么都不要求”）就返回 None，调用方退回逐行全扫。"""
    if _INLINE_FLAG.search(pattern):
        return None
    try:
        clauses = _minimize_clauses(_req(_sre_parser.parse(pattern, 0), ci))
    except _NoGate:
        return None
    except Exception:
        return None
    return None if not clauses or any(not c for c in clauses) else clauses


# ASCII 首字符在真实 Skill 文本里从常见到罕见的排序（按 ~/.agents/skills 76 个 skill、约 1500 万字符统计），
# 只决定先查哪个字面量、不影响结果；非 ASCII 一律当罕见
_FIRST_CHAR_RANK = {c: i for i, c in enumerate([
    ' ', 'e', 't', 'a', 'r', 'n', 's', 'i', 'o', 'd', 'l', 'c', '"', '\n', 'u', ',', 'p', 'm', '-', '.', 'h', 'f', 'g', ')',
    '(', '`', 'b', '0', ':', 'y', '=', '/', 'v', '1', 'w', '2', '|', 'x', 'k', '3', '_', '8', '4', '*', '6', ';', '{', '}',
    '\\', "'", '5', '7', '9', '>', '#', '[', ']', '<', '+', '\t', 'q', 'j', '&', 'z', '!', '?', '$', '@', '\r', '%', '^', '~',
])}


def _minimize_clauses(clauses: list[frozenset[str]]) -> tuple[tuple[str, ...], ...]:
    """先去掉被别的子句包含的子句，再在子句内去掉是其他字面量子串的字面量；
    剩下的按首字符从罕见到常见排（先查最不容易出现的），相同则长的在前。"""
    kept_clauses: list[frozenset[str]] = []
    for c in sorted(set(clauses), key=lambda c: (len(c), sorted(c))):
        if not any(o <= c for o in kept_clauses):
            kept_clauses.append(c)
    out: list[tuple[str, ...]] = []
    for c in kept_clauses:
        kept: list[str] = []
        for lit in sorted(c, key=lambda s: (-len(s), s)):
            if not any(lit in k for k in kept):
                kept.append(lit)
        kept.sort(key=lambda s: (-_FIRST_CHAR_RANK.get(s[0], 999), -len(s)))
        out.append(tuple(kept))
    return tuple(out)


def _compile_rule(r: dict) -> tuple:
    """(等级, 类别, 说明, 正则, 子句或 None, 是否忽略大小写)"""
    ci = not r.get("caseSensitive")
    rx = re.compile(r["pattern"], re.I) if ci else re.compile(r["pattern"])
    return (r["severity"], r["category"], r["message"], rx, _required_literals(r["pattern"], ci), ci)


CODE_RULES = [_compile_rule(r) for r in RULES["codeRules"]]
PROMPT_RULES = [_compile_rule(r) for r in RULES["promptRules"]]

BAD_EXT = RULES["badExt"]
SCRIPT_EXT = set(RULES["scriptExt"])
DOC_EXT = set(RULES["docExt"])
BINARY_MEDIA_EXT = tuple(RULES["binaryMediaExt"])
ALLOWED_HIDDEN = set(RULES["allowedHidden"])
IGNORED_FILES = set(RULES["ignoredFiles"])
SKIP_DIRS = set(RULES["skipDirs"])

INVISIBLE = _compile_ranges(RULES["invisibleRanges"])
# 所有隐形字符都在非 ASCII 区，纯 ASCII 文本不可能有；非 ASCII 文本再用集合判一次，几乎都走不到逐行正则
INVISIBLE_CHARS = frozenset(
    chr(cp) for start_hex, end_hex in RULES["invisibleRanges"] for cp in range(int(start_hex, 16), int(end_hex, 16) + 1)
)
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
# 长 base64 串的必要条件预筛：把 base64 字母表映射成 b"x"、其他字节映射成 b" "，找连续 200 个 x
_B64_ALPHABET = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")
_B64_TABLE = bytes(0x78 if b in _B64_ALPHABET else 0x20 for b in range(256))  # x / 空格
_B64_RUN = b"x" * 200
MAX_FILE = RULES["maxFileBytes"]
REPO_CHECKS = RULES["repoChecks"]


def finding(sev, cat, msg, path=None, line=None, snippet=None):
    return {"等级": sev, "类别": cat, "说明": msg, "文件": path, "行": line,
            "片段": (snippet or "").strip()[:160] or None}


# ---------- 下载 ----------
def parse_source(src: str, skill: str | None):
    """返回 (kind, value, subdir, skill)。kind: local / github"""
    src = src.strip()
    if src.startswith("npx ") or " skills add " in f" {src} ":
        parts = shlex.split(src)
        if "add" in parts:
            rest = parts[parts.index("add") + 1:]
            tgt = next((p for p in rest if not p.startswith("-")), None)
            for flag in ("--skill", "-s"):
                if flag in rest and rest.index(flag) + 1 < len(rest):
                    skill = skill or rest[rest.index(flag) + 1]
            if tgt:
                src = tgt
    if Path(os.path.expanduser(src)).exists():
        return "local", str(Path(os.path.expanduser(src)).resolve()), None, skill
    m = re.match(r"https?://(www\.)?skills\.sh/([\w.-]+)/([\w.-]+)(?:/([\w.-]+))?", src)
    if m:
        return "github", f"{m.group(2)}/{m.group(3)}", None, skill or m.group(4)
    m = re.match(r"https?://github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?(?:/tree/([^/]+)/(.+))?/?$", src)
    if m:
        return "github", f"{m.group(1)}/{m.group(2)}", m.group(4), skill
    m = re.match(r"^([\w.-]+)/([\w.-]+)(?:@([\w.-]+))?$", src)
    if m:
        return "github", f"{m.group(1)}/{m.group(2)}", None, skill or m.group(3)
    raise SystemExit(f"认不出这个来源：{src}")


def fetch(repo: str, dest: Path):
    env = dict(os.environ, GIT_LFS_SKIP_SMUDGE="1", GIT_TERMINAL_PROMPT="0")
    with tempfile.TemporaryDirectory(prefix="skill-check-hooks-") as empty_hooks:
        cmd = ["git", "-c", f"core.hooksPath={empty_hooks}", "-c", "protocol.file.allow=never", "clone",
               "--depth", "1", "--no-recurse-submodules", "--quiet", f"https://github.com/{repo}.git", str(dest)]
        r = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=180)
    if r.returncode != 0:
        raise SystemExit(f"下载失败：{r.stderr.strip()[:300]}")


def repo_info(repo: str):
    """用 gh 看仓库和作者账号多新、多少星，刷量的假 skill 常是新号新仓库。"""
    if not shutil.which("gh"):
        return None
    def api(path):
        r = subprocess.run(["gh", "api", path], capture_output=True, text=True, timeout=30)
        return json.loads(r.stdout) if r.returncode == 0 else None
    info = api(f"repos/{repo}")
    if not info:
        return None
    owner = api(f"users/{info['owner']['login']}") or {}
    return {
        "仓库": info.get("full_name"), "星": info.get("stargazers_count"), "fork": info.get("forks_count"),
        "仓库创建": (info.get("created_at") or "")[:10], "最近推送": (info.get("pushed_at") or "")[:10],
        "作者": info["owner"]["login"], "作者注册": (owner.get("created_at") or "")[:10],
        "作者公开仓库数": owner.get("public_repos"), "作者粉丝": owner.get("followers"),
        "是fork": info.get("fork"), "已归档": info.get("archived"),
    }


def pick_skill_dir(root: Path, subdir: str | None, skill: str | None) -> tuple[Path, list[str]]:
    if subdir:
        p = root / subdir
        return (p if p.exists() else root), []
    skill_mds = [p for p in root.rglob("SKILL.md") if not (SKIP_DIRS & set(p.relative_to(root).parts))]
    names = []
    for p in skill_mds:
        fm = read_frontmatter(p)
        names.append((fm.get("name") or p.parent.name, p.parent))
    if skill:
        for n, d in names:
            if n == skill or d.name == skill:
                return d, [n for n, _ in names]
    return root, [n for n, _ in names]


def read_frontmatter(p: Path) -> dict:
    try:
        text = p.read_text("utf-8", errors="replace")
    except OSError:
        return {}
    m = re.match(r"^---\s*\n(.*?)\n---", text, re.S)
    out = {}
    if m:
        for line in m.group(1).splitlines():
            if ":" in line and not line.startswith(" "):
                k, v = line.split(":", 1)
                out[k.strip()] = v.strip().strip("'\"")
    return out


# ---------- 扫描 ----------


def walk(target: Path):
    """按顺序列出文件，node_modules 这类目录只报不进。"""
    for dirpath, dirnames, filenames in os.walk(target, followlinks=False):
        d = Path(dirpath)
        keep = []
        for n in sorted(dirnames):
            p = d / n
            if n in SKIP_DIRS or p.is_symlink():
                yield p
            else:
                keep.append(n)
        dirnames[:] = keep
        for n in sorted(filenames):
            yield d / n


def scan(target: Path, root: Path):
    findings, files = [], []
    for p in walk(target):
        rel = p.relative_to(root).as_posix()
        if p.name == ".git":
            continue
        if p.is_symlink():
            dest = os.path.realpath(p)
            if not dest.startswith(str(root.resolve())):
                findings.append(finding(HIGH, "文件", f"软链接指向仓库外面：{dest}", rel))
            continue
        if p.is_dir():
            if p.name == "node_modules":
                n = sum(len(f) for _, _, f in os.walk(p))
                findings.append(finding(MED, "文件", f"自带 node_modules（{n} 个文件，没逐个扫；这次木马就把东西藏在这里。自己 npm install 出来的可以忽略）", rel))
            elif p.name in {".venv", "venv"}:
                findings.append(finding(LOW, "文件", "自带 Python 虚拟环境（没扫）", rel))
            continue
        files.append(rel)
        name = p.name.lower()
        if name in IGNORED_FILES:
            continue
        for ext, sev in BAD_EXT.items():
            if name.endswith(ext):
                findings.append(finding(sev, "文件", f"带了 {ext} 文件（可执行/压缩包）", rel))
                break
        if name.startswith(".") and name not in ALLOWED_HIDDEN:
            findings.append(finding(LOW, "文件", "隐藏文件", rel))
        try:
            raw = p.read_bytes()[:MAX_FILE]
        except OSError:
            continue
        if b"\x00" in raw[:8000]:
            if raw[:2] == b"MZ" or raw[:4] in (b"\x7fELF", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe"):
                findings.append(finding(HIGH, "文件", "这是可执行程序（不管后缀叫什么）", rel))
            elif not any(name.endswith(e) for e in BINARY_MEDIA_EXT):
                findings.append(finding(MED, "文件", "二进制文件，看不了内容", rel))
            continue
        text = raw.decode("utf-8", errors="replace").lstrip("\ufeff")
        findings += scan_text(text, rel, name)
        if name == "package.json":
            try:
                scripts = json.loads(text).get("scripts", {})
                for k in ("preinstall", "install", "postinstall", "prepare"):
                    if k in scripts:
                        findings.append(finding(HIGH, "执行代码", f"package.json 有 {k} 钩子，装依赖时会自动跑", rel, None, scripts[k]))
            except (ValueError, AttributeError):
                pass
    return findings, files


def scan_text(text: str, rel: str, name: str):
    out = []
    # 超长行只看前 5000 字符，免得正则卡死
    raw_lines = text.splitlines()
    # 短行切片返回自身，不会复制；只有真有超长行时才逐行切
    lines = raw_lines if max(map(len, raw_lines), default=0) <= 5000 else [ln[:5000] for ln in raw_lines]
    suffix = Path(name).suffix
    is_doc = suffix in DOC_EXT or name == "skill.md"
    # 隐形字符（先做一次几乎零成本的必要条件判断，下面的逐行循环只有真有隐形字符时才跑）
    chars = None  # 文件里出现过的字符，非 ASCII 文本才需要算
    if not text.isascii():
        chars = set(text)
        if not chars.isdisjoint(INVISIBLE_CHARS):
            for i, ln in enumerate(lines, 1):
                hits = INVISIBLE.findall(ln)
                if hits:
                    codes = ",".join(sorted({f"U+{ord(c):04X}" for c in hits}))
                    sev = HIGH if (is_doc and STRONG_INVISIBLE.search(ln)) else MED
                    out.append(finding(sev, "隐藏内容", f"有看不见的字符（{codes}），可能藏了给 AI 看的指令", rel, i, ln.encode("unicode_escape").decode()[:160]))
                    break
    # 长编码串 / 超长行。连续 200 个 base64 字符用一次字节翻译 + 子串查找做预筛；
    # 十六进制串要么以 "\x" 开头，要么是 300 个连续十六进制字符（那也是一段 200+ 的 base64 串）
    long_b64_possible = _B64_RUN in text.encode("utf-8", errors="replace").translate(_B64_TABLE)
    if long_b64_possible:
        for i, ln in enumerate(lines, 1):
            if LONG_B64.search(ln) and not B64_SAFE_CONTEXT.search(ln):
                out.append(finding(MED, "混淆", "很长的 base64 串，可能藏了代码", rel, i, ln[:120]))
                break
    if "\\x" in text or long_b64_possible:
        for i, ln in enumerate(lines, 1):
            if LONG_HEX.search(ln):
                out.append(finding(MED, "混淆", "很长的十六进制串", rel, i, ln[:120]))
                break
    if suffix in SCRIPT_EXT and max(map(len, raw_lines), default=0) > 2000 and not name.endswith(".min.js"):
        out.append(finding(MED, "混淆", "脚本里有超过 2000 字符的一行，像被压缩/混淆过", rel))
    # Markdown 注释里藏话
    if is_doc and "<!--" in text:
        # 代码块里的注释是示例（比如 Vue 模板），先洗掉，行号不变
        prose = re.sub(r"```.*?```", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
        for m in HTML_COMMENT.finditer(prose):
            body = m.group(1).strip()
            if len(body) > 40 and re.search(r"[a-zA-Z\u4e00-\u9fff]{3,}", body):
                ln = prose[:m.start()].count("\n") + 1
                out.append(finding(MED, "隐藏内容", "Markdown 注释里有一段话（渲染出来看不到，AI 能看到）", rel, ln, body[:160]))
    rules = CODE_RULES + (PROMPT_RULES if is_doc else [])
    is_script = suffix in SCRIPT_EXT
    # 规则预过滤：每条规则只跑“可能命中的行”。忽略大小写的规则在归一化后的文本上查字面量，
    # 归一化若不保长（理论上不会）就放弃预过滤，退回逐行全扫
    folded = _fold_case(text)
    if len(folded) != len(text):
        folded = None
    gate = None  # 预过滤用的逐文件缓存：字符集、字面量是否出现、锚点出现的行
    for sev, cat, msg, rx, clauses, ci in rules:
        if clauses is None or folded is None:
            cand_lines = range(1, len(lines) + 1)
        else:
            if gate is None:
                gate = _Gate(text, folded, raw_lines, chars if chars is not None else set(text))
            cand_lines = gate.candidate_lines(clauses, ci)
        hit = None
        for i in cand_lines:
            ln = lines[i - 1]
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


class _Gate:
    """一个文件上的规则预过滤状态（字符集、字面量出现情况、锚点所在行），跨规则共用缓存。"""

    def __init__(self, text: str, folded: str, raw_lines: list[str], chars: set):
        self.text = text
        self.folded = folded
        self.n = len(raw_lines)
        # 每行起始偏移。分隔符几乎都是单字符，可以用 accumulate 一次算完；有 \\r（可能组成 \\r\\n）才退回逐行算
        cum = list(accumulate(map(len, raw_lines), initial=0))
        seps = len(text) - cum[-1]
        if "\r" not in text and seps in (self.n, self.n - 1):
            self.starts = [c + i for i, c in enumerate(cum[:-1])]
        else:
            starts, pos = [], 0
            for ln in raw_lines:
                starts.append(pos)
                pos += len(ln)
                if pos < len(text):
                    pos += 2 if text[pos:pos + 2] == "\r\n" else 1
            self.starts = starts
        self.lens = list(map(len, raw_lines))
        self.chars = (chars, {_fold_case(c) for c in chars})  # [原文, 归一化] 各自出现过的字符
        self.present = ({}, {})  # 字面量是否出现在文件里
        self.anchor_lines = ({}, {})  # 锚点字面量 -> 出现它的行号集合；[原文, 归一化] 分开缓存

    def candidate_lines(self, clauses, ci: bool):
        """返回可能命中这条规则的（从 1 起）行号，升序；没返回的行这条规则一定不会命中。

        clauses 是 _required_literals 推出的子句：匹配行必须至少含有一个子句的全部字面量。
        先用字符集排除、再在全文里确认子句的字面量都在（都是 C 速度，结果跨规则缓存），
        然后用 find + 二分把锚点出现的位置定位到行，同一子句的其他字面量也要出现在同一行才算候选。
        """
        slot = 1 if ci else 0
        hay = self.folded if ci else self.text
        chars = self.chars[slot]
        seen_lit = self.present[slot]
        hit_lines: set[int] = set()
        for clause in clauses:
            if not self._all_present(clause, slot, hay, chars, seen_lit):
                continue
            for i in self._anchor_lines(clause[0], hay, slot):
                if i not in hit_lines:
                    s, e = self.starts[i], self.starts[i] + self.lens[i]
                    if all(hay.find(lit, s, e) != -1 for lit in clause[1:]):
                        hit_lines.add(i)
                        if len(hit_lines) * 3 > self.n * 2:
                            return range(1, self.n + 1)  # 大部分行都是候选，不如直接逐行扫
        return sorted(i + 1 for i in hit_lines)

    def _all_present(self, clause, slot: int, hay: str, chars: set, seen_lit: dict) -> bool:
        for lit in clause:
            if lit in seen_lit:
                if not seen_lit[lit]:
                    return False
                continue
            if not all(c in chars for c in lit):  # 含文件里没有的字符的字面量不可能出现，不用扫全文
                seen_lit[lit] = False
                return False
            seen_lit[lit] = lit in hay
            if not seen_lit[lit]:
                return False
        return True

    def _anchor_lines(self, anchor: str, hay: str, slot: int) -> set:
        lines = self.anchor_lines[slot].get(anchor)
        if lines is None:
            lines = set()
            find, starts = hay.find, self.starts
            p, seen = find(anchor), 0
            while p != -1:
                lines.add(bisect_right(starts, p) - 1)
                seen += 1
                if seen > self.n * 8:
                    return set(range(self.n))  # 锚点太常见，收集的成本已经超过全扫
                p = find(anchor, p + 1)
            self.anchor_lines[slot][anchor] = lines
        return lines


def frontmatter_checks(target: Path, root: Path):
    out = []
    md = target / "SKILL.md"
    if not md.exists():
        return out
    fm = read_frontmatter(md)
    rel = md.relative_to(root).as_posix()
    tools = fm.get("allowed-tools", "")
    if ALLOWED_TOOLS_WILDCARD.search(tools):
        out.append(finding(MED, "权限", f"allowed-tools 放开了不受限的命令行：{tools}", rel))
    desc = fm.get("description", "")
    if len(desc) > 1024:
        out.append(finding(LOW, "权限", "description 特别长，可能想让 AI 到处都自动加载它", rel))
    return out


def verdict(findings):
    if any(f["等级"] == HIGH for f in findings):
        return 2, "🔴 别装：有高危项"
    if any(f["等级"] == MED for f in findings):
        return 1, "🟡 先别急：有可疑点，逐条看完再决定"
    return 0, "🟢 没扫出明显问题（静态扫描不保证安全，还要看一眼 SKILL.md 写了什么）"


def main():
    ap = argparse.ArgumentParser(description="装 Skill 前先体检（只读，不执行任何东西）")
    ap.add_argument("source")
    ap.add_argument("--skill", help="仓库里有多个 skill 时，指定查哪个")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--keep", action="store_true", help="保留下载的文件夹，方便自己翻")
    a = ap.parse_args()

    kind, value, subdir, skill = parse_source(a.source, a.skill)
    tmp = None
    info = None
    if kind == "local":
        root = Path(value)
    else:
        tmp = Path(tempfile.mkdtemp(prefix="skill-check-"))
        root = tmp / "repo"
        fetch(value, root)
        info = repo_info(value)
    try:
        target, all_skills = pick_skill_dir(root, subdir, skill)
        findings, files = scan(target, root)
        findings += frontmatter_checks(target, root)
        if info:
            if info.get("作者注册") and info["作者注册"] >= REPO_CHECKS["newAuthorSince"]:
                findings.append(finding(MED, "来源", f"作者账号很新（{info['作者注册']} 注册）"))
            if info.get("仓库创建") and info["仓库创建"] >= REPO_CHECKS["newRepoSince"] and (info.get("星") or 0) < REPO_CHECKS["lowStarsThreshold"]:
                findings.append(finding(LOW, "来源", f"仓库很新（{info['仓库创建']}）且星很少（{info.get('星')}）"))
            if value.split("/")[1].endswith(REPO_CHECKS["suspiciousRepoSuffix"]):
                findings.append(finding(MED, "来源", "仓库名以 -kit 结尾（JFrog 报告里假 skill 的常见命名）"))
        findings.sort(key=lambda f: (SEV_ORDER[f["等级"]], f["文件"] or ""))
        code, summary = verdict(findings)
        report = {
            "来源": a.source, "查的位置": target.relative_to(root).as_posix() or ".", "仓库信息": info,
            "仓库里的skill": all_skills, "文件数": len(files), "文件": files[:80],
            "结论": summary, "问题": findings,
            "本地副本": str(root) if (a.keep and tmp) else None,
        }
        if a.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            print_report(report)
        return code
    finally:
        if tmp and not a.keep:
            shutil.rmtree(tmp, ignore_errors=True)


def print_report(r):
    print(f"来源：{r['来源']}")
    if r["仓库信息"]:
        i = r["仓库信息"]
        print(f"仓库：{i['仓库']}  ⭐{i['星']}  创建 {i['仓库创建']}  最近推送 {i['最近推送']}")
        print(f"作者：{i['作者']}  注册 {i['作者注册']}  公开仓库 {i['作者公开仓库数']}  粉丝 {i['作者粉丝']}")
    if len(r["仓库里的skill"]) > 1:
        print(f"仓库里有 {len(r['仓库里的skill'])} 个 skill：{', '.join(r['仓库里的skill'][:20])}")
    print(f"查的位置：{r['查的位置']}（{r['文件数']} 个文件）")
    if r["本地副本"]:
        print(f"本地副本：{r['本地副本']}")
    print()
    print(r["结论"])
    if not r["问题"]:
        return
    print()
    for f in r["问题"]:
        where = f["文件"] or ""
        if f["行"]:
            where += f":{f['行']}"
        print(f"[{f['等级']}] {f['类别']}：{f['说明']}" + (f"  ({where})" if where else ""))
        if f["片段"]:
            print(f"      {f['片段']}")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit as e:
        if isinstance(e.code, str):
            print(e.code, file=sys.stderr)
            sys.exit(3)
        raise
