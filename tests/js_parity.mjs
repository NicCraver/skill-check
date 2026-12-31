#!/usr/bin/env node
/**
 * 跨引擎一致性：用 JS 版引擎（src/engine/scanner.ts）跑 Python 测试套件的同一批用例和 5 个内置演示样本，
 * 把结果以 JSON 输出给 tests/test_js_parity.py 比对。需要 Node >= 22.18（原生去类型 + JSON import attributes）。
 *
 * 用法：node tests/js_parity.mjs <fixtures.json>
 */
import fs from 'node:fs';
import { scanText } from '../src/engine/scanner.ts';
import { MALICIOUS_SAMPLES, runMaliciousSampleById } from '../src/engine/sample.ts';

const fixturePath = process.argv[2];
if (!fixturePath) {
  console.error('usage: node tests/js_parity.mjs <fixtures.json>');
  process.exit(2);
}
const fixtures = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

const norm = (f) => ({ 等级: f.等级, 类别: f.类别, 说明: f.说明, 文件: f.文件 ?? null, 行: f.行 ?? null, 片段: f.片段 ?? null });

const fixtureResults = fixtures.map((c) => ({
  label: c.label,
  findings: scanText(c.text, c.filename, c.filename.toLowerCase()).map(norm),
}));

// 内置演示样本：导出每个文件的文本，供 Python 用 scan_text 逐文件比对；并带上整体结论码
const samples = MALICIOUS_SAMPLES.map((meta) => {
  const report = runMaliciousSampleById(meta.id);
  const files = Object.entries(report.fileContents).map(([path, text]) => ({ path, text }));
  const perFile = files.map((f) => ({
    path: f.path,
    findings: scanText(f.text, f.path, f.path.split('/').pop().toLowerCase()).map(norm),
  }));
  return {
    id: meta.id,
    expectedTone: meta.expectedTone,
    code: report.结论码,
    verdict: report.结论,
    files,
    perFile,
    allFindings: report.问题.map(norm),
  };
});

process.stdout.write(JSON.stringify({ node: process.version, fixtures: fixtureResults, samples }));
