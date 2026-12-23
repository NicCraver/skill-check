import rulesData from '../../rules.json' with { type: 'json' };
import type { Finding, RepoInfo, RulesConfig, ScanReport, Severity, VirtualEntry } from './types.ts';

export const RULES: RulesConfig = rulesData as unknown as RulesConfig;

export const HIGH: Severity = RULES.severities.HIGH;
export const MED: Severity = RULES.severities.MED;
export const LOW: Severity = RULES.severities.LOW;

export const SEV_ORDER: Record<Severity, number> = {
  高危: 0,
  可疑: 1,
  留意: 2,
};

function compileRanges(ranges: [string, string][], flags: string): RegExp {
  const parts = ranges.map(([startHex, endHex]) => {
    const start = String.fromCodePoint(parseInt(startHex, 16));
    const end = String.fromCodePoint(parseInt(endHex, 16));
    return start === end ? start : `${start}-${end}`;
  });
  return new RegExp(`[${parts.join('')}]`, flags);
}

const SCRIPT_EXT = new Set(RULES.scriptExt);
const DOC_EXT = new Set(RULES.docExt);
const BINARY_MEDIA_EXT = RULES.binaryMediaExt;
const ALLOWED_HIDDEN = new Set(RULES.allowedHidden);
const IGNORED_FILES = new Set(RULES.ignoredFiles);
export const SKIP_DIRS = new Set(RULES.skipDirs);
export const MAX_FILE = RULES.maxFileBytes;

const INVISIBLE_GLOBAL = compileRanges(RULES.invisibleRanges, 'gu');
const STRONG_INVISIBLE = compileRanges(RULES.strongInvisibleRanges, 'u');
const MENTION = new RegExp(RULES.patterns.mention, 'i');
const NEGATED = new RegExp(RULES.patterns.negated, 'i');
const LONG_B64 = new RegExp(RULES.patterns.longB64);
const LONG_HEX = new RegExp(RULES.patterns.longHex);
const HTML_COMMENT_GLOBAL = new RegExp(RULES.patterns.htmlComment, 'gs');
const ALLOWED_TOOLS_WILDCARD = new RegExp(RULES.patterns.allowedToolsWildcard);
const B64_SAFE_CONTEXT = new RegExp(RULES.patterns.b64SafeContext);
const SCRIPT_COMMENT_RE = /^\s*(#|\/\/|\*|\/\*|--|REM\b|::)/i;
const WORD_CHARS_RE = /[a-zA-Z\u4e00-\u9fff]{3,}/;

const COMPILED_CODE_RULES = RULES.codeRules.map((r) => ({
  ...r,
  rx: new RegExp(r.pattern, r.caseSensitive ? '' : 'i'),
}));

const COMPILED_PROMPT_RULES = RULES.promptRules.map((r) => ({
  ...r,
  rx: new RegExp(r.pattern, r.caseSensitive ? '' : 'i'),
}));

const BAD_EXT_ENTRIES = Object.entries(RULES.badExt) as [string, Severity][];

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

export function makeFinding(
  sev: Severity,
  cat: string,
  msg: string,
  path: string | null = null,
  line: number | null = null,
  snippet: string | null = null
): Finding {
  const trimmed = (snippet ?? '').trim().slice(0, 160);
  return {
    等级: sev,
    类别: cat,
    说明: msg,
    文件: path,
    行: line,
    片段: trimmed || null,
  };
}

const PY_LINE_BREAK = /\r\n|[\n\r\x0b\x0c\x1c-\x1e\x85\u2028\u2029]/g;

export function pySplitLines(text: string): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let start = 0;
  PY_LINE_BREAK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PY_LINE_BREAK.exec(text)) !== null) {
    lines.push(text.slice(start, m.index));
    start = m.index + m[0].length;
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

export function pySuffix(filename: string): string {
  const base = filename.split('/').pop() ?? filename;
  const i = base.lastIndexOf('.');
  if (i <= 0 || i === base.length - 1) return '';
  if (/^\.+$/.test(base.slice(0, i))) return '';
  return base.slice(i);
}

function pythonUnicodeEscape(str: string): string {
  let out = '';
  for (const ch of str) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (cp >= 0x20 && cp <= 0x7e) out += ch;
    else if (cp <= 0xff) out += '\\x' + cp.toString(16).padStart(2, '0');
    else if (cp <= 0xffff) out += '\\u' + cp.toString(16).padStart(4, '0');
    else out += '\\U' + cp.toString(16).padStart(8, '0');
  }
  return out;
}

export function readFrontmatter(text: string): Record<string, string> {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const m = normalized.match(/^---\s*\n(.*?)\n---/s);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of pySplitLines(m[1])) {
    if (line.includes(':') && !line.startsWith(' ')) {
      const idx = line.indexOf(':');
      const k = line.slice(0, idx).trim();
      const v = line
        .slice(idx + 1)
        .trim()
        .replace(/^['"]+|['"]+$/g, '');
      out[k] = v;
    }
  }
  return out;
}

export function decodeTextBytes(raw: Uint8Array): string {
  return UTF8_DECODER.decode(raw).replace(/^\ufeff+/, '');
}

export function isBinaryBuffer(raw: Uint8Array): boolean {
  const limit = Math.min(raw.length, 8000);
  for (let i = 0; i < limit; i++) {
    if (raw[i] === 0) return true;
  }
  return false;
}

export function isExecutableMagic(raw: Uint8Array): boolean {
  if (raw.length >= 2 && raw[0] === 0x4d && raw[1] === 0x5a) return true; // MZ
  if (raw.length >= 4) {
    const b0 = raw[0],
      b1 = raw[1],
      b2 = raw[2],
      b3 = raw[3];
    if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true; // \x7fELF
    if (b0 === 0xcf && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) return true; // Mach-O 64 LE
    if (b0 === 0xca && b1 === 0xfe && b2 === 0xba && b3 === 0xbe) return true; // Mach-O universal / Java class
  }
  return false;
}

export function scanText(text: string, rel: string, lowerName: string): Finding[] {
  const out: Finding[] = [];
  const rawLines = pySplitLines(text);
  const lines = rawLines.map((ln) => ln.slice(0, 5000));
  const suffix = pySuffix(lowerName);
  const isDoc = DOC_EXT.has(suffix) || lowerName === 'skill.md';
  const isScript = SCRIPT_EXT.has(suffix);

  // 隐形字符
  for (let idx = 0; idx < lines.length; idx++) {
    const ln = lines[idx];
    const hits = ln.match(INVISIBLE_GLOBAL);
    if (hits && hits.length > 0) {
      const codeSet = new Set(hits.map((c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`));
      const codes = Array.from(codeSet).sort().join(',');
      const sev: Severity = isDoc && STRONG_INVISIBLE.test(ln) ? HIGH : MED;
      out.push(
        makeFinding(
          sev,
          '隐藏内容',
          `有看不见的字符（${codes}），可能藏了给 AI 看的指令`,
          rel,
          idx + 1,
          pythonUnicodeEscape(ln).slice(0, 160)
        )
      );
      break;
    }
  }

  // 长 base64 串
  for (let idx = 0; idx < lines.length; idx++) {
    const ln = lines[idx];
    if (LONG_B64.test(ln) && !B64_SAFE_CONTEXT.test(ln)) {
      out.push(makeFinding(MED, '混淆', '很长的 base64 串，可能藏了代码', rel, idx + 1, ln.slice(0, 120)));
      break;
    }
  }

  // 长十六进制串
  for (let idx = 0; idx < lines.length; idx++) {
    const ln = lines[idx];
    if (LONG_HEX.test(ln)) {
      out.push(makeFinding(MED, '混淆', '很长的十六进制串', rel, idx + 1, ln.slice(0, 120)));
      break;
    }
  }

  // 超长脚本行
  if (isScript && rawLines.some((ln) => ln.length > 2000) && !lowerName.endsWith('.min.js')) {
    out.push(makeFinding(MED, '混淆', '脚本里有超过 2000 字符的一行，像被压缩/混淆过', rel));
  }

  // Markdown 注释里藏话
  if (isDoc) {
    const prose = text.replace(/```.*?```/gs, (m) => '\n'.repeat((m.match(/\n/g) || []).length));
    HTML_COMMENT_GLOBAL.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HTML_COMMENT_GLOBAL.exec(prose)) !== null) {
      const body = m[1].trim();
      if (body.length > 40 && WORD_CHARS_RE.test(body)) {
        const before = prose.slice(0, m.index);
        let nlCount = 0;
        for (let k = 0; k < before.length; k++) {
          if (before.charCodeAt(k) === 10) nlCount++;
        }
        out.push(
          makeFinding(
            MED,
            '隐藏内容',
            'Markdown 注释里有一段话（渲染出来看不到，AI 能看到）',
            rel,
            nlCount + 1,
            body.slice(0, 160)
          )
        );
      }
    }
  }

  // 规则匹配
  const rules = isDoc ? [...COMPILED_CODE_RULES, ...COMPILED_PROMPT_RULES] : COMPILED_CODE_RULES;
  for (const rule of rules) {
    let hit: [number, string, boolean] | null = null;
    for (let idx = 0; idx < lines.length; idx++) {
      const ln = lines[idx];
      if (rule.rx.test(ln)) {
        if (rule.category === '提示词注入' && rule.message.startsWith('要 AI 不经确认') && NEGATED.test(ln)) {
          continue;
        }
        let comment = isScript && SCRIPT_COMMENT_RE.test(ln);
        comment = comment || (rule.category === '提示词注入' && MENTION.test(ln));
        if (!comment) {
          hit = [idx + 1, ln, false];
          break;
        }
        if (!hit) {
          hit = [idx + 1, ln, true];
        }
      }
    }
    if (!hit) continue;
    const [lineNum, ln, comment] = hit;
    let s: Severity = rule.severity;
    if (comment) {
      s = rule.severity === HIGH ? MED : LOW;
    }
    if (
      isDoc &&
      lowerName !== 'skill.md' &&
      (rule.category === '远程执行' || rule.category === '提示词注入') &&
      s === HIGH
    ) {
      s = MED;
    }
    if (
      isDoc &&
      !['提示词注入', '隐藏内容', '外发', '偷数据', '远程执行'].includes(rule.category) &&
      rule.severity === MED
    ) {
      s = LOW;
    }
    out.push(
      makeFinding(
        s,
        rule.category,
        rule.message + (comment ? '（像是在举例或写在注释里）' : ''),
        rel,
        lineNum,
        ln
      )
    );
  }

  return out;
}

export function verdict(findings: Finding[]): [0 | 1 | 2, string] {
  if (findings.some((f) => f.等级 === HIGH)) {
    return [2, '🔴 别装：有高危项'];
  }
  if (findings.some((f) => f.等级 === MED)) {
    return [1, '🟡 先别急：有可疑点，逐条看完再决定'];
  }
  return [0, '🟢 没扫出明显问题（静态扫描不保证安全，还要看一眼 SKILL.md 写了什么）'];
}

function cmpCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Order VirtualEntry items in the exact top-down directory traversal order
 * that Python's os.walk + walk() uses: at each directory level, skipped dirs
 * & symlink dirs first (sorted), then direct files (sorted), then recurse into
 * child directories (sorted).
 */
function sortEntriesLikePyWalk(entries: VirtualEntry[], targetPrefix: string): VirtualEntry[] {
  interface DirNode {
    name: string;
    special: VirtualEntry[]; // skipped_dir or symlink
    files: VirtualEntry[];
    subdirs: Map<string, DirNode>;
  }
  const makeNode = (name: string): DirNode => ({
    name,
    special: [],
    files: [],
    subdirs: new Map(),
  });

  const rootNode = makeNode('');
  const normPrefix = targetPrefix ? targetPrefix.replace(/^\/+|\/+$/g, '') : '';

  for (const entry of entries) {
    const p = entry.path.replace(/^\/+|\/+$/g, '');
    if (!p) continue;
    let relFromTarget = p;
    if (normPrefix) {
      if (p === normPrefix) continue;
      if (!p.startsWith(normPrefix + '/')) continue;
      relFromTarget = p.slice(normPrefix.length + 1);
    }
    const parts = relFromTarget.split('/');
    let cur = rootNode;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      let child = cur.subdirs.get(seg);
      if (!child) {
        child = makeNode(seg);
        cur.subdirs.set(seg, child);
      }
      cur = child;
    }
    if (entry.kind === 'file') {
      cur.files.push(entry);
    } else {
      cur.special.push(entry);
    }
  }

  const ordered: VirtualEntry[] = [];
  function visit(node: DirNode) {
    // Yield skipped_dir and symlink entries in sorted basename order
    const specials = [...node.special].sort((a, b) =>
      cmpCodePoint(a.path.split('/').pop() ?? a.path, b.path.split('/').pop() ?? b.path)
    );
    for (const s of specials) ordered.push(s);

    // Yield direct files in sorted basename order
    const files = [...node.files].sort((a, b) =>
      cmpCodePoint(a.path.split('/').pop() ?? a.path, b.path.split('/').pop() ?? b.path)
    );
    for (const f of files) ordered.push(f);

    // Recurse into subdirs in sorted order
    const subKeys = Array.from(node.subdirs.keys()).sort(cmpCodePoint);
    for (const k of subKeys) {
      visit(node.subdirs.get(k)!);
    }
  }

  visit(rootNode);
  return ordered;
}

export interface ScanOptions {
  sourceLabel: string;
  entries: VirtualEntry[];
  /** Target subdirectory inside root, e.g. "" or "skills/pdf" */
  targetDir?: string;
  repoInfo?: RepoInfo | null;
  repoNameForChecks?: string | null;
  allSkills?: string[];
  skillName?: string;
  notes?: string[];
  isSample?: boolean;
}

export function runScan(opts: ScanOptions): ScanReport {
  const targetDir = (opts.targetDir ?? '').replace(/^\/+|\/+$/g, '');
  const ordered = sortEntriesLikePyWalk(opts.entries, targetDir);

  const findings: Finding[] = [];
  const files: string[] = [];
  const fileContents: Record<string, string> = {};

  let targetSkillMdPath: string | null = null;
  let targetSkillMdText: string | null = null;
  const expectedSkillMd = targetDir ? `${targetDir}/SKILL.md` : 'SKILL.md';

  for (const entry of ordered) {
    const rel = entry.path;
    const baseName = rel.split('/').pop() ?? rel;

    if (baseName === '.git') continue;

    if (entry.kind === 'symlink') {
      if (entry.escapesRoot) {
        findings.push(makeFinding(HIGH, '文件', `软链接指向仓库外面：${entry.target}`, rel));
      }
      continue;
    }

    if (entry.kind === 'skipped_dir') {
      if (entry.dirName === 'node_modules') {
        findings.push(
          makeFinding(
            MED,
            '文件',
            `自带 node_modules（${entry.fileCount} 个文件，没逐个扫；这次木马就把东西藏在这里。自己 npm install 出来的可以忽略）`,
            rel
          )
        );
      } else if (entry.dirName === '.venv' || entry.dirName === 'venv') {
        findings.push(makeFinding(LOW, '文件', '自带 Python 虚拟环境（没扫）', rel));
      }
      continue;
    }

    files.push(rel);
    const lowerName = baseName.toLowerCase();
    if (IGNORED_FILES.has(lowerName)) continue;

    for (const [ext, sev] of BAD_EXT_ENTRIES) {
      if (lowerName.endsWith(ext)) {
        findings.push(makeFinding(sev, '文件', `带了 ${ext} 文件（可执行/压缩包）`, rel));
        break;
      }
    }

    if (lowerName.startsWith('.') && !ALLOWED_HIDDEN.has(lowerName)) {
      findings.push(makeFinding(LOW, '文件', '隐藏文件', rel));
    }

    const raw = entry.bytes.length > MAX_FILE ? entry.bytes.subarray(0, MAX_FILE) : entry.bytes;
    if (isBinaryBuffer(raw)) {
      if (isExecutableMagic(raw)) {
        findings.push(makeFinding(HIGH, '文件', '这是可执行程序（不管后缀叫什么）', rel));
      } else if (!BINARY_MEDIA_EXT.some((e) => lowerName.endsWith(e))) {
        findings.push(makeFinding(MED, '文件', '二进制文件，看不了内容', rel));
      }
      continue;
    }

    const text = decodeTextBytes(raw);
    fileContents[rel] = text;

    if (rel === expectedSkillMd) {
      targetSkillMdPath = rel;
      targetSkillMdText = text;
    }

    findings.push(...scanText(text, rel, lowerName));

    if (lowerName === 'package.json') {
      try {
        const parsed = JSON.parse(text);
        const scripts = parsed && typeof parsed === 'object' ? parsed.scripts : null;
        if (scripts && typeof scripts === 'object') {
          for (const k of ['preinstall', 'install', 'postinstall', 'prepare']) {
            if (Object.prototype.hasOwnProperty.call(scripts, k)) {
              findings.push(
                makeFinding(
                  HIGH,
                  '执行代码',
                  `package.json 有 ${k} 钩子，装依赖时会自动跑`,
                  rel,
                  null,
                  typeof scripts[k] === 'string' ? scripts[k] : String(scripts[k] ?? '')
                )
              );
            }
          }
        }
      } catch {
        // Ignore invalid package.json, same as Python
      }
    }
  }

  // Frontmatter checks on target/SKILL.md
  let detectedSkillName = opts.skillName || '';
  if (targetSkillMdText !== null && targetSkillMdPath !== null) {
    const fm = readFrontmatter(targetSkillMdText);
    if (!detectedSkillName && fm.name) {
      detectedSkillName = fm.name;
    }
    const tools = fm['allowed-tools'] ?? '';
    if (ALLOWED_TOOLS_WILDCARD.test(tools)) {
      findings.push(makeFinding(MED, '权限', `allowed-tools 放开了不受限的命令行：${tools}`, targetSkillMdPath));
    }
    const desc = fm.description ?? '';
    if (desc.length > 1024) {
      findings.push(makeFinding(LOW, '权限', 'description 特别长，可能想让 AI 到处都自动加载它', targetSkillMdPath));
    }
  }

  // Repo metadata checks
  const info = opts.repoInfo ?? null;
  if (info) {
    if (info.作者注册 && info.作者注册 >= RULES.repoChecks.newAuthorSince) {
      findings.push(makeFinding(MED, '来源', `作者账号很新（${info.作者注册} 注册）`));
    }
    if (
      info.仓库创建 &&
      info.仓库创建 >= RULES.repoChecks.newRepoSince &&
      (info.星 || 0) < RULES.repoChecks.lowStarsThreshold
    ) {
      findings.push(makeFinding(LOW, '来源', `仓库很新（${info.仓库创建}）且星很少（${info.星}）`));
    }
    const repoShort = opts.repoNameForChecks ?? info.仓库.split('/')[1] ?? '';
    if (repoShort.endsWith(RULES.repoChecks.suspiciousRepoSuffix)) {
      findings.push(makeFinding(MED, '来源', '仓库名以 -kit 结尾（JFrog 报告里假 skill 的常见命名）'));
    }
  }

  // Sort identically to Python: (SEV_ORDER[f["等级"]], f["文件"] or "")
  findings.sort((a, b) => {
    const sevDiff = SEV_ORDER[a.等级] - SEV_ORDER[b.等级];
    if (sevDiff !== 0) return sevDiff;
    return cmpCodePoint(a.文件 ?? '', b.文件 ?? '');
  });

  const [code, summary] = verdict(findings);
  const fallbackName =
    detectedSkillName ||
    (targetDir ? targetDir.split('/').pop()! : '') ||
    (info ? info.仓库 : '') ||
    opts.sourceLabel;

  return {
    来源: opts.sourceLabel,
    skillName: fallbackName,
    查的位置: targetDir || '.',
    仓库信息: info,
    仓库里的skill: opts.allSkills ?? [],
    文件数: files.length,
    文件: files.slice(0, 80),
    结论码: code,
    结论: summary,
    问题: findings,
    fileContents,
    notes: opts.notes,
    isSample: opts.isSample,
  };
}
