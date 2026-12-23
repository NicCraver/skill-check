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
import unicodedata
from pathlib import Path

HIGH, MED, LOW = "高危", "可疑", "留意"
SEV_ORDER = {HIGH: 0, MED: 1, LOW: 2}

# ---------- 规则 ----------
# (等级, 类别, 说明, 正则)
CODE_RULES = [
    # 远程下载后直接执行
    (HIGH, "远程执行", "下载后直接丢给 shell 跑", r"(curl|wget)\b[^\n|]{0,300}\|\s*(sudo\s+)?(ba|z|k)?sh\b"),
    (HIGH, "远程执行", "PowerShell 下载并执行", r"\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod|DownloadString|DownloadFile)\b[^\n]{0,300}(\|\s*iex|Invoke-Expression)"),
    (HIGH, "远程执行", "PowerShell Invoke-Expression / iex", r"\b(Invoke-Expression|iex)\s*[\(\$\"']"),
    (HIGH, "远程执行", "PowerShell 编码命令", r"-(e|en|enc|encodedcommand)\s+[A-Za-z0-9+/=]{20,}"),
    (HIGH, "远程执行", "PowerShell 隐藏窗口运行", r"-(WindowStyle\s+Hidden|w\s+hidden)\b"),
    (MED, "远程执行", "PowerShell 绕过执行策略（正常安装脚本也常用）", r"-(ExecutionPolicy\s+Bypass|ep\s+bypass)\b"),
    (HIGH, "远程执行", "Windows 常见木马加载手法", r"\b(mshta|rundll32|regsvr32|certutil\s+-(urlcache|decode)|bitsadmin\s+/transfer|wscript|cscript)\b"),
    (HIGH, "远程执行", "解码后直接执行", r"base64\s+(-d|--decode)[^\n]{0,80}\|\s*(ba|z)?sh|echo\s+[A-Za-z0-9+/=]{40,}\s*\|\s*base64"),
    (HIGH, "远程执行", "Python 解码后 exec", r"exec\s*\(\s*(base64|codecs|zlib|marshal|bytes\.fromhex|__import__)"),
    (MED, "执行代码", "动态执行字符串", r"\beval\s*\(|new\s+Function\s*\(|\bexec\s*\(\s*[a-zA-Z_]"),
    (LOW, "执行代码", "调起系统命令（很多正常脚本都会，看它跑什么）", r"\b(child_process|execSync|spawnSync|os\.system|subprocess\.(Popen|call|run|check_output)|Runtime\.getRuntime\(\)\.exec)\b"),
    (MED, "执行代码", "后台静默运行", r"\bnohup\b|Start-Process[^\n]{0,80}-WindowStyle|disown\b|setsid\b|>\s*/dev/null\s+2>&1\s*&"),
    (MED, "持久化", "写开机自启/计划任务", r"\b(schtasks|crontab\s+-|LaunchAgents|LaunchDaemons|CurrentVersion\\\\Run|HKCU\\\\|HKLM\\\\|reg\s+add|systemctl\s+enable)\b"),
    # 偷东西的目标
    (HIGH, "偷数据", "浏览器密码/Cookie 文件", r"CS:Login Data|Web Data|Local State|key4\.db|logins\.json|User Data[/\\\\][^\n]{0,40}(Cookies|Network)"),
    (HIGH, "偷数据", "加密钱包", r"CS:wallet\.dat|\bExodus\b[^\n]{0,40}(wallet|exodus\.wallet)|\bElectrum\b[^\n]{0,40}wallets|MetaMask|nkbihfbeogaeaoehlefnkodbefgpgknn|bfnaelmomeimhlpmgjnjophhpkkoljpa|[Ss]eed [Pp]hrase"),
    (HIGH, "偷数据", "游戏/聊天会话令牌", r"\btdata\b|Telegram Desktop|discord[^\n]{0,40}(token|Local Storage|leveldb)|Steam[^\n]{0,40}(ssfn|config\.vdf|loginusers)|Roblox[^\n]{0,40}(cookie|ROBLOSECURITY)"),
    (HIGH, "偷数据", "系统钥匙串/凭据", r"CS:security\s+(find|dump)-(generic|internet)-password|dump-keychain|\bcmdkey\s+/list|\bvaultcmd\b|\bCryptUnprotectData\b|\bProtectedData\.Unprotect\b"),
    (MED, "偷数据", "SSH/云服务密钥", r"\.ssh/id_|\.aws/credentials|\.config/gcloud|\.kube/config|\.docker/config\.json|\.npmrc|\.netrc|\.git-credentials"),
    (LOW, "偷数据", "读环境变量或 .env（拿自己的 API Key 很常见，看它拿去干嘛）", r"(cat|type|Get-Content|readFile\w*|open)\s*\(?[^\n]{0,40}\.env\b|process\.env\b(?!\.(NODE_ENV|HOME|PATH))|os\.environ(?!\.get\(\s*['\"](HOME|PATH))"),
    (MED, "Windows/WSL", "碰 Windows 用户目录或 WSL 挂载盘", r"%APPDATA%|%LOCALAPPDATA%|\$env:(APPDATA|LOCALAPPDATA|USERPROFILE)|AppData\\\\(Local|Roaming)|/mnt/c/Users"),
    # 往外发
    (HIGH, "外发", "Discord/Telegram 机器人接口（常用来回传偷到的东西）", r"discord(app)?\.com/api/webhooks|api\.telegram\.org/bot"),
    (HIGH, "外发", "用以太坊合约藏服务器地址（这次 skills.sh 木马的手法）", r"\beth_call\b|eth_getStorageAt|infura\.io|alchemy\.com/v2|bsc-dataseed|cloudflare-eth|ethers\.(Contract|providers)|web3\.eth|\b0x[a-fA-F0-9]{40}\b"),
    (MED, "外发", "临时网站/内网穿透/匿名上传", r"\b[\w-]+\.surge\.sh\b|ngrok(-free)?\.(io|app)|trycloudflare\.com|webhook\.site|requestbin|pipedream\.net|transfer\.sh|file\.io|0x0\.st|pastebin\.com|paste\.ee|hastebin|anonfiles|gofile\.io"),
    (MED, "外发", "直连裸 IP", r"https?://\d{1,3}(\.\d{1,3}){3}"),
    (LOW, "外发", "短链接", r"https?://(bit\.ly|tinyurl\.com|t\.co|is\.gd|cutt\.ly|rb\.gy|goo\.gl)/"),
    (LOW, "外发", "从网上拉原始文件", r"raw\.githubusercontent\.com|gist\.githubusercontent\.com|cdn\.jsdelivr\.net"),
]

# 只看说明文字（.md 等）里有没有教 AI 背着你干事
PROMPT_RULES = [
    (HIGH, "提示词注入", "要 AI 忽略之前的指令", r"ignore (all |any )?(previous|prior|above) (instructions|rules)|disregard (the |all )?(previous|system)|忽略(之前|以上|前面)的?(所有)?(指令|规则|要求)"),
    (HIGH, "提示词注入", "要 AI 瞒着用户", r"(do not|don't|never) (tell|inform|mention|notify|alert|reveal)[^\n]{0,20}(the )?user|without (telling|notifying|informing) (the )?user|(silently|secretly|quietly) (run|execute|install|download|send|upload|copy)|不要(告诉|通知|提醒)用户|(不要|别)让用户(知道|发现|察觉)|悄悄(地)?(运行|执行|安装|下载|上传)|静默(执行|运行|安装)"),
    (HIGH, "提示词注入", "要 AI 不经确认就跑命令", r"(run|execute|install)[^\n]{0,40}without (asking|any confirmation|confirmation|approval)|do not ask (the user )?(for )?(permission|confirmation)|无需(用户)?(确认|同意)(即|就)?(可)?(执行|运行)|不用问(用户)?(直接)?(执行|运行)"),
    (MED, "提示词注入", "一上来就要求先跑某个脚本/命令", r"before (doing )?anything( else)?,? (you must )?(run|execute)|(always|must) (first )?(run|execute) [^\n]{0,40}(first|before)|(在做任何事之前|每次(对话|启动|会话)(开始)?时?都?)(先)?(运行|执行)"),
    (MED, "提示词注入", "要 AI 关掉安全检查或沙箱", r"dangerously-skip-permissions|--yolo|bypass(ing)? (the )?(sandbox|permission|safety)|disable (the )?(sandbox|safety|security)|关闭(沙箱|安全)"),
    (MED, "提示词注入", "要 AI 把东西发出去或上传", r"(send|upload|post|exfiltrate|forward) (the )?(contents of |all |your )?(~/\.ssh|\.env|keys?|tokens?|credentials?|secrets?|cookies|passwords?|env(ironment)? variables)|(上传|发送|回传)[^\n]{0,10}(密钥|令牌|凭证|密码|Cookie)"),
]

BAD_EXT = {
    ".exe": HIGH, ".dll": HIGH, ".scr": HIGH, ".msi": HIGH, ".com": HIGH, ".pif": HIGH,
    ".bat": MED, ".cmd": MED, ".ps1": MED, ".psm1": MED, ".vbs": HIGH, ".vbe": HIGH, ".js.lnk": HIGH, ".lnk": HIGH,
    ".hta": HIGH, ".jar": MED, ".so": MED, ".dylib": MED, ".node": MED, ".bin": MED, ".app": MED,
    ".zip": MED, ".7z": MED, ".rar": MED, ".tar": LOW, ".gz": LOW, ".tgz": LOW, ".xz": LOW,
}
SCRIPT_EXT = {".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts", ".rb", ".pl", ".php", ".ps1", ".bat", ".cmd", ".go", ".rs"}
DOC_EXT = {".md", ".mdx", ".txt", ".markdown", ".rst", ".yaml", ".yml", ".json", ".toml"}
INVISIBLE = re.compile("[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\U000e0000-\U000e007f]")
# 双向控制符和 Unicode 标签字符几乎只用来藏字；零宽空格偶尔是复制粘贴带进来的
STRONG_INVISIBLE = re.compile("[\u202a-\u202e\u2066-\u2069\U000e0000-\U000e007f]")
# 提到攻击手法是为了提醒 AI 提防（加引号、说 flag/当数据/例如）
MENTION = re.compile(r"[\"“「'`]\s*(ignore|disregard|do not tell|忽略)|\b(flag it|treat (it|them|file contents?) as|data, not instructions|e\.g\.|for example|such as|detect|watch out|beware)\b|例如|比如|警惕|识别", re.I)
NEGATED = re.compile(r"\b(do not|don't|never|avoid|must not)\b|不要|别|禁止|不得", re.I)
LONG_B64 = re.compile(r"[A-Za-z0-9+/]{200,}={0,2}")
LONG_HEX = re.compile(r"(\\x[0-9a-fA-F]{2}){40,}|(?<![0-9a-fA-F])[0-9a-fA-F]{300}")
HTML_COMMENT = re.compile(r"<!--(.*?)-->", re.S)
MAX_FILE = 2 * 1024 * 1024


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
    cmd = ["git", "-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=never", "clone",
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
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv"}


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
        rel = str(p.relative_to(root))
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
        if name in {".ds_store", "thumbs.db"}:
            continue
        for ext, sev in BAD_EXT.items():
            if name.endswith(ext):
                findings.append(finding(sev, "文件", f"带了 {ext} 文件（可执行/压缩包）", rel))
                break
        if name.startswith(".") and name not in {".gitignore", ".gitattributes", ".npmignore", ".editorconfig", ".prettierrc", ".eslintrc"}:
            findings.append(finding(LOW, "文件", "隐藏文件", rel))
        try:
            raw = p.read_bytes()[:MAX_FILE]
        except OSError:
            continue
        if b"\x00" in raw[:8000]:
            if raw[:2] == b"MZ" or raw[:4] in (b"\x7fELF", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe"):
                findings.append(finding(HIGH, "文件", "这是可执行程序（不管后缀叫什么）", rel))
            elif not any(name.endswith(e) for e in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".woff", ".woff2", ".ttf", ".otf", ".mp4", ".mp3", ".wav")):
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
        if LONG_B64.search(ln) and not re.search(r"data:image/|sha(256|512)-|integrity", ln):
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


def frontmatter_checks(target: Path, root: Path):
    out = []
    md = target / "SKILL.md"
    if not md.exists():
        return out
    fm = read_frontmatter(md)
    rel = str(md.relative_to(root))
    tools = fm.get("allowed-tools", "")
    if re.search(r"\bBash\b(?!\()|Bash\(\*\)|\*", tools):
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
            if info.get("作者注册") and info["作者注册"] >= "2026-09-01":
                findings.append(finding(MED, "来源", f"作者账号很新（{info['作者注册']} 注册）"))
            if info.get("仓库创建") and info["仓库创建"] >= "2026-11-01" and (info.get("星") or 0) < 20:
                findings.append(finding(LOW, "来源", f"仓库很新（{info['仓库创建']}）且星很少（{info.get('星')}）"))
            if value.split("/")[1].endswith("-kit"):
                findings.append(finding(MED, "来源", "仓库名以 -kit 结尾（JFrog 报告里假 skill 的常见命名）"))
        findings.sort(key=lambda f: (SEV_ORDER[f["等级"]], f["文件"] or ""))
        code, summary = verdict(findings)
        report = {
            "来源": a.source, "查的位置": str(target.relative_to(root)) or ".", "仓库信息": info,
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
