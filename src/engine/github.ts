import { MAX_FILE, RULES, SKIP_DIRS, readFrontmatter, runScan } from './scanner.ts';
import type { ParsedSource, RepoInfo, ScanReport, SkillCandidate, VirtualEntry } from './types.ts';

export const MAX_GITHUB_FILES = 150;
const FETCH_CONCURRENCY = 8;

export class GitHubRateLimitError extends Error {
  readonly resetAt: Date | null;
  readonly repo: string;
  readonly zipUrl: string;

  constructor(repo: string, resetAt: Date | null, branch = 'main') {
    const resetStr = resetAt
      ? resetAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '稍后';
    super(`GitHub 匿名 API 已达每小时 60 次上限（预计 ${resetStr} 恢复）。请改用「上传本地文件」拖入该仓库的 ZIP 压缩包继续体检。`);
    this.name = 'GitHubRateLimitError';
    this.resetAt = resetAt;
    this.repo = repo;
    this.zipUrl = `https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.zip`;
  }
}

export interface GitHubTreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  size?: number;
}

export interface GitHubRepoContext {
  rawInput: string;
  parsed: ParsedSource;
  branch: string;
  repoInfo: RepoInfo;
  tree: GitHubTreeItem[];
  truncated: boolean;
  candidates: SkillCandidate[];
}

export type GitHubInspectOutcome =
  | { status: 'ready'; report: ScanReport; context: GitHubRepoContext }
  | { status: 'select_skill'; context: GitHubRepoContext };

function checkRateLimit(res: Response, repo: string, branch = 'main', bodyText = ''): void {
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const resetHeader = res.headers.get('x-ratelimit-reset');
    if (remaining === '0' || /rate limit/i.test(bodyText)) {
      const resetAt = resetHeader ? new Date(Number(resetHeader) * 1000) : null;
      throw new GitHubRateLimitError(repo, resetAt, branch);
    }
  }
}

async function fetchJson<T>(url: string, repo: string, branch = 'main'): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    checkRateLimit(res, repo, branch, text);
    if (res.status === 404) {
      throw new Error(`在 GitHub 上找不到 ${repo}（仓库不存在、已下架，或是私有仓库）。`);
    }
    throw new Error(`拉取 GitHub 数据失败（HTTP ${res.status}）${text ? `：${text.slice(0, 120)}` : ''}`);
  }
  return (await res.json()) as T;
}

function encodeRepoPath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function fetchRawBytes(owner: string, repoName: string, branch: string, filePath: string): Promise<Uint8Array> {
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/${encodeURIComponent(branch)}/${encodeRepoPath(filePath)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`下载文件失败：${filePath}（HTTP ${res.status}）`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= items.length) break;
      results[i] = await fn(items[i], i);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function hasSkippedSegment(path: string): boolean {
  const parts = path.split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    if (SKIP_DIRS.has(parts[i])) return true;
  }
  return false;
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

function baseName(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}

function symlinkEscapesRoot(symlinkPath: string, target: string): boolean {
  const cleanTarget = target.trim();
  if (!cleanTarget) return false;
  if (cleanTarget.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(cleanTarget)) {
    return true;
  }
  const dirParts = parentDir(symlinkPath) ? parentDir(symlinkPath).split('/') : [];
  const targetParts = cleanTarget.split('/');
  const stack = [...dirParts];
  for (const part of targetParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return true;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return false;
}

/**
 * Step 1: Fetch repo metadata, owner info, and git tree.
 * Automatically picks the target skill when unambiguous, or returns
 * `select_skill` so the user can choose from a multi-skill repository.
 */
export async function inspectGitHubSource(
  rawInput: string,
  parsed: ParsedSource,
  onProgress?: (msg: string) => void
): Promise<GitHubInspectOutcome> {
  const { owner, repoName, repo } = parsed;

  onProgress?.(`正在查询仓库信息 ${repo}…`);
  const repoJson = await fetchJson<{
    full_name: string;
    default_branch: string;
    stargazers_count: number;
    forks_count: number;
    created_at?: string;
    pushed_at?: string;
    fork?: boolean;
    archived?: boolean;
    owner?: { login?: string };
  }>(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`, repo);

  const branch = parsed.branch || repoJson.default_branch || 'main';
  const ownerLogin = repoJson.owner?.login || owner;

  onProgress?.(`正在查询作者信息与文件目录（分支 ${branch}）…`);
  const [ownerJson, treeJson] = await Promise.all([
    fetchJson<{
      created_at?: string;
      public_repos?: number;
      followers?: number;
    }>(`https://api.github.com/users/${encodeURIComponent(ownerLogin)}`, repo, branch).catch((err) => {
      if (err instanceof GitHubRateLimitError) throw err;
      return {} as { created_at?: string; public_repos?: number; followers?: number };
    }),
    fetchJson<{
      tree?: GitHubTreeItem[];
      truncated?: boolean;
    }>(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      repo,
      branch
    ),
  ]);

  const repoInfo: RepoInfo = {
    仓库: repoJson.full_name || repo,
    星: repoJson.stargazers_count ?? 0,
    fork: repoJson.forks_count ?? 0,
    仓库创建: (repoJson.created_at ?? '').slice(0, 10),
    最近推送: (repoJson.pushed_at ?? '').slice(0, 10),
    作者: ownerLogin,
    作者注册: (ownerJson.created_at ?? '').slice(0, 10),
    作者公开仓库数: ownerJson.public_repos ?? null,
    作者粉丝: ownerJson.followers ?? null,
    是fork: Boolean(repoJson.fork),
    已归档: Boolean(repoJson.archived),
    默认分支: branch,
  };

  const tree = treeJson.tree ?? [];
  const truncated = Boolean(treeJson.truncated);

  // Discover all SKILL.md files (ignoring SKIP_DIRS)
  const skillMdItems = tree.filter(
    (item) => item.type === 'blob' && baseName(item.path) === 'SKILL.md' && !hasSkippedSegment(item.path)
  );

  let candidates: SkillCandidate[] = skillMdItems.map((item) => {
    const dir = parentDir(item.path);
    const fallbackName = dir ? baseName(dir) : repoName;
    return {
      name: fallbackName,
      dir,
      skillMdPath: item.path,
    };
  });

  // If explicit subdir was provided in URL (/tree/branch/subdir)
  if (parsed.subdir) {
    const cleanSub = parsed.subdir.replace(/^\/+|\/+$/g, '');
    const exists = tree.some((item) => item.path === cleanSub || item.path.startsWith(cleanSub + '/'));
    const context: GitHubRepoContext = {
      rawInput,
      parsed,
      branch,
      repoInfo,
      tree,
      truncated,
      candidates,
    };
    const report = await scanGitHubSubdir(context, exists ? cleanSub : '', undefined, onProgress);
    return { status: 'ready', report, context };
  }

  // If multiple skills exist, enrich candidates' frontmatter (up to 40 SKILL.md files via raw.githubusercontent.com — does not use API quota)
  if (candidates.length > 1) {
    const toRead = candidates.slice(0, 40);
    onProgress?.(`发现 ${candidates.length} 个 Skill，正在识别目录…`);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    await mapWithConcurrency(toRead, FETCH_CONCURRENCY, async (cand) => {
      try {
        const bytes = await fetchRawBytes(owner, repoName, branch, cand.skillMdPath);
        const fm = readFrontmatter(decoder.decode(bytes));
        if (fm.name) cand.name = fm.name;
        if (fm.description) cand.description = fm.description;
      } catch {
        // Keep folder basename fallback
      }
    });
  }

  const context: GitHubRepoContext = {
    rawInput,
    parsed,
    branch,
    repoInfo,
    tree,
    truncated,
    candidates,
  };

  // Match requested --skill / skills.sh skill name
  if (parsed.skill && candidates.length > 0) {
    const matched = candidates.find(
      (c) => c.name === parsed.skill || (c.dir ? baseName(c.dir) : repoName) === parsed.skill
    );
    if (matched) {
      const report = await scanGitHubSubdir(context, matched.dir, matched.name, onProgress);
      return { status: 'ready', report, context };
    }
    // Requested skill not found -> let user pick from available skills
    if (candidates.length > 1) {
      return { status: 'select_skill', context };
    }
  }

  // Multiple skills in repo and no specific skill requested -> let user pick
  if (candidates.length > 1) {
    return { status: 'select_skill', context };
  }

  // Single skill or repo without SKILL.md -> scan directly
  const targetDir = candidates.length === 1 ? candidates[0].dir : '';
  const targetName = candidates.length === 1 ? candidates[0].name : repoName;
  const report = await scanGitHubSubdir(context, targetDir, targetName, onProgress);
  return { status: 'ready', report, context };
}

/**
 * Step 2: Fetch text/binary files under `targetDir` from raw.githubusercontent.com and run scan.
 */
export async function scanGitHubSubdir(
  context: GitHubRepoContext,
  targetDir: string,
  skillName?: string,
  onProgress?: (msg: string) => void
): Promise<ScanReport> {
  const { parsed, branch, repoInfo, tree, truncated, candidates, rawInput } = context;
  const normTarget = targetDir.replace(/^\/+|\/+$/g, '');
  const notes: string[] = [];

  if (truncated) {
    notes.push('该仓库文件极多，GitHub 目录树接口返回了截断列表，部分深层文件可能未包含。');
  }

  // Partition items inside targetDir:
  // 1) skipped dirs (node_modules, .venv, venv, __pycache__) -> count files inside, do NOT download
  // 2) symlinks (mode === '120000')
  // 3) normal blobs outside skipped dirs
  const skippedDirCounts = new Map<string, { dirName: string; count: number }>();
  const blobsToInspect: GitHubTreeItem[] = [];
  const symlinksToInspect: GitHubTreeItem[] = [];

  for (const item of tree) {
    if (normTarget) {
      if (item.path !== normTarget && !item.path.startsWith(normTarget + '/')) continue;
    }
    const relFromTarget = normTarget
      ? item.path === normTarget
        ? ''
        : item.path.slice(normTarget.length + 1)
      : item.path;
    if (!relFromTarget) continue;

    const segs = relFromTarget.split('/');
    // Check if any segment is in SKIP_DIRS
    let skipIdx = -1;
    for (let i = 0; i < segs.length; i++) {
      if (SKIP_DIRS.has(segs[i])) {
        skipIdx = i;
        break;
      }
    }

    if (skipIdx !== -1) {
      const skipSeg = segs[skipIdx];
      if (skipSeg === '.git') continue;
      const skipPath = (normTarget ? normTarget + '/' : '') + segs.slice(0, skipIdx + 1).join('/');
      let rec = skippedDirCounts.get(skipPath);
      if (!rec) {
        rec = { dirName: skipSeg, count: 0 };
        skippedDirCounts.set(skipPath, rec);
      }
      if (item.type === 'blob') {
        rec.count++;
      }
      continue;
    }

    if (item.type !== 'blob') continue;
    if (item.mode === '120000') {
      symlinksToInspect.push(item);
    } else {
      blobsToInspect.push(item);
    }
  }

  const entries: VirtualEntry[] = [];

  for (const [skipPath, rec] of skippedDirCounts.entries()) {
    entries.push({
      kind: 'skipped_dir',
      path: skipPath,
      dirName: rec.dirName,
      fileCount: rec.count,
    });
  }

  // Cap number of files fetched from raw.githubusercontent.com
  let selectedBlobs = blobsToInspect;
  if (blobsToInspect.length > MAX_GITHUB_FILES) {
    // Always keep SKILL.md, package.json, and scripts prioritized
    const prioritized = [...blobsToInspect].sort((a, b) => {
      const score = (p: string) => {
        const lower = baseName(p).toLowerCase();
        if (lower === 'skill.md') return 0;
        if (lower === 'package.json') return 1;
        if (RULES.scriptExt.some((e) => lower.endsWith(e))) return 2;
        if (RULES.docExt.some((e) => lower.endsWith(e))) return 3;
        return 4;
      };
      return score(a.path) - score(b.path);
    });
    selectedBlobs = prioritized.slice(0, MAX_GITHUB_FILES);
    notes.push(`该目录共有 ${blobsToInspect.length} 个文件，浏览器模式已优先拉取前 ${MAX_GITHUB_FILES} 个关键文件（SKILL.md、脚本、文档等）。`);
  }

  const totalToFetch = selectedBlobs.length + symlinksToInspect.length;
  let done = 0;
  let skippedLargeCount = 0;

  onProgress?.(`正在拉取 ${totalToFetch} 个文件进行本地扫描…`);

  // Fetch symlinks
  await mapWithConcurrency(symlinksToInspect, FETCH_CONCURRENCY, async (item) => {
    try {
      const bytes = await fetchRawBytes(parsed.owner, parsed.repoName, branch, item.path);
      const target = new TextDecoder('utf-8').decode(bytes).trim();
      entries.push({
        kind: 'symlink',
        path: item.path,
        target,
        escapesRoot: symlinkEscapesRoot(item.path, target),
      });
    } catch {
      // Ignore unreachable symlink blob
    } finally {
      done++;
    }
  });

  // Fetch regular files
  await mapWithConcurrency(selectedBlobs, FETCH_CONCURRENCY, async (item) => {
    const lower = baseName(item.path).toLowerCase();
    const isMedia = RULES.binaryMediaExt.some((e) => lower.endsWith(e));
    const size = item.size ?? 0;

    // Skip downloading huge files (> 2MB) or large media (> 512KB) to protect mobile bandwidth
    if (size > MAX_FILE || (isMedia && size > 512 * 1024)) {
      if (isMedia) {
        // Synthesize a minimal non-executable binary buffer so media files are counted without false positives
        entries.push({ kind: 'file', path: item.path, bytes: new Uint8Array([0, 0, 0, 0]) });
      } else {
        skippedLargeCount++;
        entries.push({ kind: 'file', path: item.path, bytes: new Uint8Array(0) });
      }
      done++;
      return;
    }

    try {
      const bytes = await fetchRawBytes(parsed.owner, parsed.repoName, branch, item.path);
      entries.push({ kind: 'file', path: item.path, bytes });
    } catch {
      notes.push(`部分文件拉取失败，已跳过：${item.path}`);
    } finally {
      done++;
      if (done % 10 === 0 || done === totalToFetch) {
        onProgress?.(`正在拉取文件（${done}/${totalToFetch}）…`);
      }
    }
  });

  if (skippedLargeCount > 0) {
    notes.push(`跳过了 ${skippedLargeCount} 个超过 2MB 的大文件内容读取（文件名/后缀仍已检查）。`);
  }

  return runScan({
    sourceLabel: rawInput,
    entries,
    targetDir: normTarget,
    repoInfo,
    repoNameForChecks: parsed.repoName,
    allSkills: candidates.map((c) => c.name),
    skillName,
    notes: notes.length > 0 ? notes : undefined,
  });
}
