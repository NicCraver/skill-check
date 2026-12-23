import type JSZip from 'jszip';
import { MAX_FILE, SKIP_DIRS, readFrontmatter, runScan } from './scanner.ts';
import type { ScanReport, SkillCandidate, VirtualEntry } from './types.ts';

const MAX_UPLOAD_FILES = 600;

export interface LocalArchiveContext {
  sourceLabel: string;
  entries: VirtualEntry[];
  candidates: SkillCandidate[];
  notes: string[];
}

export type LocalInspectOutcome =
  | { status: 'ready'; report: ScanReport; context: LocalArchiveContext }
  | { status: 'select_skill'; context: LocalArchiveContext };

function normalizeRelPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

function baseName(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}

/**
 * If all paths share a single top-level wrapper folder (typical of GitHub ZIPs
 * like `skills-main/...` or folder uploads like `my-skill/...`), strip it cleanly.
 */
function stripCommonTopFolder(paths: string[]): { prefix: string; rootName: string | null } {
  const nonEmpty = paths.filter((p) => p && !p.startsWith('__MACOSX/'));
  if (nonEmpty.length === 0) return { prefix: '', rootName: null };
  const firstSeg = nonEmpty[0].split('/')[0];
  if (!firstSeg) return { prefix: '', rootName: null };
  const allUnderFirst = nonEmpty.every((p) => p.startsWith(firstSeg + '/'));
  if (allUnderFirst) {
    return { prefix: firstSeg + '/', rootName: firstSeg };
  }
  return { prefix: '', rootName: null };
}

function discoverCandidates(entries: VirtualEntry[], fallbackName: string): SkillCandidate[] {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const candidates: SkillCandidate[] = [];
  for (const e of entries) {
    if (e.kind !== 'file') continue;
    if (baseName(e.path) !== 'SKILL.md') continue;
    const dir = parentDir(e.path);
    const text = decoder.decode(e.bytes.subarray(0, 16384));
    const fm = readFrontmatter(text);
    candidates.push({
      name: fm.name || (dir ? baseName(dir) : fallbackName),
      dir,
      skillMdPath: e.path,
      description: fm.description,
    });
  }
  return candidates;
}

export function scanLocalContext(context: LocalArchiveContext, targetDir: string, skillName?: string): ScanReport {
  return runScan({
    sourceLabel: context.sourceLabel,
    entries: context.entries,
    targetDir,
    allSkills: context.candidates.map((c) => c.name),
    skillName,
    notes: context.notes.length > 0 ? context.notes : undefined,
  });
}

function finalizeLocalContext(
  sourceLabel: string,
  fallbackName: string,
  entries: VirtualEntry[],
  notes: string[]
): LocalInspectOutcome {
  const candidates = discoverCandidates(entries, fallbackName);
  const context: LocalArchiveContext = {
    sourceLabel,
    entries,
    candidates,
    notes,
  };

  if (candidates.length > 1) {
    return { status: 'select_skill', context };
  }

  const targetDir = candidates.length === 1 ? candidates[0].dir : '';
  const skillName = candidates.length === 1 ? candidates[0].name : fallbackName;
  const report = scanLocalContext(context, targetDir, skillName);
  return { status: 'ready', report, context };
}

/**
 * Parse a .zip archive entirely in the browser using JSZip.
 */
export async function inspectZipFile(
  file: File,
  onProgress?: (msg: string) => void
): Promise<LocalInspectOutcome> {
  onProgress?.(`正在本地解压 ${file.name}…`);
  // 只有上传 ZIP 才需要，按需加载以免拖慢首屏
  const { default: Zip } = await import('jszip');
  const zip = await Zip.loadAsync(file);

  const rawFiles: { path: string; obj: JSZip.JSZipObject }[] = [];
  zip.forEach((relPath, obj) => {
    if (obj.dir) return;
    const norm = normalizeRelPath(relPath);
    if (!norm || norm.startsWith('__MACOSX/') || norm.includes('/__MACOSX/')) return;
    rawFiles.push({ path: norm, obj });
  });

  if (rawFiles.length === 0) {
    throw new Error(`压缩包 ${file.name} 里没有可检查的文件。`);
  }

  const { prefix, rootName } = stripCommonTopFolder(rawFiles.map((f) => f.path));
  const fallbackName = rootName || file.name.replace(/\.zip$/i, '');

  const skippedDirs = new Map<string, { dirName: string; count: number }>();
  const toRead: { rel: string; obj: JSZip.JSZipObject }[] = [];

  for (const item of rawFiles) {
    const rel = prefix ? item.path.slice(prefix.length) : item.path;
    if (!rel) continue;
    const segs = rel.split('/');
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
      const skipPath = segs.slice(0, skipIdx + 1).join('/');
      let rec = skippedDirs.get(skipPath);
      if (!rec) {
        rec = { dirName: skipSeg, count: 0 };
        skippedDirs.set(skipPath, rec);
      }
      rec.count++;
      continue;
    }
    toRead.push({ rel, obj: item.obj });
  }

  const notes: string[] = [];
  let selected = toRead;
  if (toRead.length > MAX_UPLOAD_FILES) {
    selected = toRead.slice(0, MAX_UPLOAD_FILES);
    notes.push(`压缩包内文件过多（共 ${toRead.length} 个），已扫描前 ${MAX_UPLOAD_FILES} 个文件。`);
  }

  const entries: VirtualEntry[] = [];
  for (const [skipPath, rec] of skippedDirs.entries()) {
    entries.push({
      kind: 'skipped_dir',
      path: skipPath,
      dirName: rec.dirName,
      fileCount: rec.count,
    });
  }

  onProgress?.(`正在读取 ${selected.length} 个文件…`);
  for (const item of selected) {
    const bytes = await item.obj.async('uint8array');
    entries.push({
      kind: 'file',
      path: item.rel,
      bytes: bytes.length > MAX_FILE ? bytes.subarray(0, MAX_FILE) : bytes,
    });
  }

  return finalizeLocalContext(`ZIP: ${file.name}`, fallbackName, entries, notes);
}

/**
 * Inspect uploaded files from <input webkitdirectory>, drag-and-drop folder,
 * or a single SKILL.md / script file.
 */
export async function inspectUploadedFiles(
  fileList: File[] | FileList,
  onProgress?: (msg: string) => void
): Promise<LocalInspectOutcome> {
  const files = Array.from(fileList);
  if (files.length === 0) {
    throw new Error('没有选中任何文件。');
  }

  // Single .zip file -> route to JSZip
  if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) {
    return inspectZipFile(files[0], onProgress);
  }

  const rawItems = files
    .map((f) => {
      const rel = normalizeRelPath((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
      return { rel, file: f };
    })
    .filter((item) => item.rel && !item.rel.startsWith('__MACOSX/'));

  const isFolder = rawItems.some((item) => item.rel.includes('/'));
  const { prefix, rootName } = isFolder
    ? stripCommonTopFolder(rawItems.map((i) => i.rel))
    : { prefix: '', rootName: null };

  const fallbackName =
    rootName ||
    (files.length === 1 ? files[0].name.replace(/\.md$/i, '') : '本地上传目录');
  const sourceLabel = rootName
    ? `文件夹: ${rootName}`
    : files.length === 1
      ? `文件: ${files[0].name}`
      : `本地文件（${files.length} 个）`;

  const skippedDirs = new Map<string, { dirName: string; count: number }>();
  const toRead: { rel: string; file: File }[] = [];

  for (const item of rawItems) {
    const rel = prefix ? item.rel.slice(prefix.length) : item.rel;
    if (!rel) continue;
    const segs = rel.split('/');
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
      const skipPath = segs.slice(0, skipIdx + 1).join('/');
      let rec = skippedDirs.get(skipPath);
      if (!rec) {
        rec = { dirName: skipSeg, count: 0 };
        skippedDirs.set(skipPath, rec);
      }
      rec.count++;
      continue;
    }
    toRead.push({ rel, file: item.file });
  }

  const notes: string[] = [];
  let selected = toRead;
  if (toRead.length > MAX_UPLOAD_FILES) {
    selected = toRead.slice(0, MAX_UPLOAD_FILES);
    notes.push(`文件夹内共有 ${toRead.length} 个文件，已扫描前 ${MAX_UPLOAD_FILES} 个文件。`);
  }

  const entries: VirtualEntry[] = [];
  for (const [skipPath, rec] of skippedDirs.entries()) {
    entries.push({
      kind: 'skipped_dir',
      path: skipPath,
      dirName: rec.dirName,
      fileCount: rec.count,
    });
  }

  onProgress?.(`正在本地读取 ${selected.length} 个文件…`);
  for (const item of selected) {
    const slice = item.file.size > MAX_FILE ? item.file.slice(0, MAX_FILE) : item.file;
    const buf = await slice.arrayBuffer();
    entries.push({
      kind: 'file',
      path: item.rel,
      bytes: new Uint8Array(buf),
    });
  }

  return finalizeLocalContext(sourceLabel, fallbackName, entries, notes);
}

/**
 * Recursively extract File objects from DragEvent DataTransferItemList (supports dropped folders & zips).
 */
export async function extractDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items || []);
  const files: File[] = [];

  async function walkEntry(entry: FileSystemEntry, pathPrefix = ''): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
      const fullPath = pathPrefix ? `${pathPrefix}/${file.name}` : file.name;
      Object.defineProperty(file, 'webkitRelativePath', {
        value: fullPath,
        configurable: true,
      });
      files.push(file);
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const children: FileSystemEntry[] = [];
      // readEntries may return batches of 100
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject)
        );
        if (batch.length === 0) break;
        children.push(...batch);
      }
      const nextPrefix = pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name;
      for (const child of children) {
        await walkEntry(child, nextPrefix);
      }
    }
  }

  let usedEntries = false;
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) {
      usedEntries = true;
      await walkEntry(entry);
    }
  }

  if (!usedEntries) {
    return Array.from(dataTransfer.files || []);
  }
  return files;
}
