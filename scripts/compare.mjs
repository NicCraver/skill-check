#!/usr/bin/env node
/**
 * 对照测试：用 Python 版（scripts/skill_check.py）和 JS 版（src/engine/scanner.ts）
 * 同时扫描 ~/.agents/skills/* 下的每一个 skill，核对结论、文件数和每一条问题。
 *
 * 用法：node scripts/compare.mjs [目标目录，默认 ~/.agents/skills]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_FILE, SKIP_DIRS, runScan } from '../src/engine/scanner.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pyScript = path.join(repoRoot, 'scripts', 'skill_check.py');

const skillsRoot = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(os.homedir(), '.agents', 'skills');

function countFilesRecursive(dir) {
  let count = 0;
  let items;
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const item of items) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      count += countFilesRecursive(full);
    } else if (item.isFile() || item.isSymbolicLink()) {
      count++;
    }
  }
  return count;
}

function readLocalEntries(skillDir) {
  const realRoot = fs.realpathSync(skillDir);
  const entries = [];

  function walkDir(curDir) {
    const items = fs.readdirSync(curDir, { withFileTypes: true });
    const subdirs = [];

    for (const item of items) {
      const full = path.join(curDir, item.name);
      const rel = path.relative(skillDir, full).split(path.sep).join('/');

      if (item.isSymbolicLink()) {
        let dest = '';
        let escapesRoot = false;
        try {
          dest = fs.realpathSync(full);
          escapesRoot = !dest.startsWith(realRoot);
        } catch {
          // Broken symlink: Python os.path.realpath resolves target path lexically
          const linkTarget = fs.readlinkSync(full);
          dest = path.resolve(path.dirname(full), linkTarget);
          escapesRoot = !dest.startsWith(realRoot);
        }
        entries.push({ kind: 'symlink', path: rel, target: dest, escapesRoot });
        continue;
      }

      if (item.isDirectory()) {
        if (SKIP_DIRS.has(item.name)) {
          if (item.name !== '.git') {
            entries.push({
              kind: 'skipped_dir',
              path: rel,
              dirName: item.name,
              fileCount: item.name === 'node_modules' ? countFilesRecursive(full) : 0,
            });
          }
        } else {
          subdirs.push(full);
        }
        continue;
      }

      if (item.isFile()) {
        let bytes;
        try {
          const fd = fs.openSync(full, 'r');
          try {
            const stat = fs.fstatSync(fd);
            const len = Math.min(stat.size, MAX_FILE);
            const buf = Buffer.allocUnsafe(len);
            const bytesRead = fs.readSync(fd, buf, 0, len, 0);
            bytes = new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
          } finally {
            fs.closeSync(fd);
          }
        } catch {
          continue;
        }
        entries.push({ kind: 'file', path: rel, bytes });
      }
    }

    for (const sub of subdirs) {
      walkDir(sub);
    }
  }

  walkDir(skillDir);
  return entries;
}

function runPython(skillDir) {
  const res = spawnSync('python3', [pyScript, skillDir, '--json'], {
    encoding: 'utf-8',
    maxBuffer: 20 * 1024 * 1024,
  });
  if (res.error) {
    throw res.error;
  }
  if (!res.stdout.trim()) {
    throw new Error(`Python 输出为空 (code=${res.status}): ${res.stderr}`);
  }
  return {
    code: res.status,
    report: JSON.parse(res.stdout),
  };
}

function normalizeFinding(f) {
  return {
    等级: f.等级,
    类别: f.类别,
    说明: f.说明,
    文件: f.文件 ?? null,
    行: f.行 ?? null,
    片段: f.片段 ?? null,
  };
}

if (!fs.existsSync(skillsRoot)) {
  console.error(`目录不存在：${skillsRoot}`);
  process.exit(1);
}

const skillNames = fs
  .readdirSync(skillsRoot)
  .filter((name) => {
    const full = path.join(skillsRoot, name);
    try {
      return fs.statSync(full).isDirectory();
    } catch {
      return false;
    }
  })
  .sort();

console.log(`开始对照 ${skillsRoot} 下的 ${skillNames.length} 个 skill…\n`);

let exactMatches = 0;
let verdictCounts = { '🔴': 0, '🟡': 0, '🟢': 0 };
const mismatches = [];

for (const name of skillNames) {
  const dir = path.join(skillsRoot, name);
  const py = runPython(dir);
  const entries = readLocalEntries(dir);
  const jsReport = runScan({
    sourceLabel: dir,
    entries,
  });

  const pyFindings = py.report.问题.map(normalizeFinding);
  const jsFindings = jsReport.问题.map(normalizeFinding);

  const verdictMatch = py.report.结论 === jsReport.结论 && py.code === jsReport.结论码;
  const fileCountMatch = py.report.文件数 === jsReport.文件数;
  const findingsMatch = JSON.stringify(pyFindings) === JSON.stringify(jsFindings);

  if (jsReport.结论码 === 2) verdictCounts['🔴']++;
  else if (jsReport.结论码 === 1) verdictCounts['🟡']++;
  else verdictCounts['🟢']++;

  if (verdictMatch && fileCountMatch && findingsMatch) {
    exactMatches++;
  } else {
    mismatches.push({
      name,
      verdictMatch,
      fileCountMatch,
      findingsMatch,
      pyCode: py.code,
      jsCode: jsReport.结论码,
      pyVerdict: py.report.结论,
      jsVerdict: jsReport.结论,
      pyFileCount: py.report.文件数,
      jsFileCount: jsReport.文件数,
      pyFindings,
      jsFindings,
    });
  }
}

console.log(`总计扫描：${skillNames.length} 个 skill`);
console.log(`结论分布：🔴 高危 ${verdictCounts['🔴']} | 🟡 可疑 ${verdictCounts['🟡']} | 🟢 无明显问题 ${verdictCounts['🟢']}`);
console.log(`完全一致：${exactMatches}/${skillNames.length}`);
console.log(`存在差异：${mismatches.length}`);

if (mismatches.length > 0) {
  console.log('\n--- 差异详情 ---');
  for (const m of mismatches) {
    console.log(`\n[${m.name}] verdictMatch=${m.verdictMatch} fileCountMatch=${m.fileCountMatch} findingsMatch=${m.findingsMatch}`);
    if (!m.verdictMatch) {
      console.log(`  PY: (${m.pyCode}) ${m.pyVerdict}`);
      console.log(`  JS: (${m.jsCode}) ${m.jsVerdict}`);
    }
    if (!m.fileCountMatch) {
      console.log(`  文件数 PY=${m.pyFileCount} JS=${m.jsFileCount}`);
    }
    if (!m.findingsMatch) {
      console.log(`  问题数 PY=${m.pyFindings.length} JS=${m.jsFindings.length}`);
      const maxLen = Math.max(m.pyFindings.length, m.jsFindings.length);
      for (let i = 0; i < maxLen; i++) {
        const pf = m.pyFindings[i];
        const jf = m.jsFindings[i];
        if (JSON.stringify(pf) !== JSON.stringify(jf)) {
          console.log(`  #${i} PY:`, JSON.stringify(pf));
          console.log(`  #${i} JS:`, JSON.stringify(jf));
        }
      }
    }
  }
  process.exit(1);
}
