import { RULES } from '../engine/scanner.ts';
import type { ScanReport } from '../engine/types.ts';

const DOC = '#5F7FB8';
const SCRIPT = '#0B5CFF';
const OTHER = '#0E9F85';
const HIT = { 高危: '#F0392E', 可疑: '#FFA800' } as const;

// shortcut: 最多画 18 个文件（有命中的优先），再多每页就小得看不清了
export const MAX_PAGES = 18;

function pageColor(path: string): string {
  const name = path.toLowerCase();
  if (RULES.scriptExt.some((e) => name.endsWith(e))) return SCRIPT;
  if (RULES.docExt.some((e) => name.endsWith(e))) return DOC;
  return OTHER;
}

/** 页脚标签：扩展名，没有就写 FILE */
function pageLabel(path: string): string {
  const ext = /[^/]\.([a-z0-9]{1,5})$/i.exec(path)?.[1];
  return ext ? ext.toUpperCase() : 'FILE';
}

/**
 * 把被扫描的包画成一排文件缩略图：每个文件一页，横线是真实代码的行，命中的行按等级标色。
 */
export function drawXray(
  ctx: CanvasRenderingContext2D,
  report: ScanReport,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  type Level = keyof typeof HIT;
  const hits = new Map<string, { worst: Level; lines: Map<number, Level> }>();
  // 问题已按等级从高到低排好，先写入的就是最严重的
  for (const f of report.问题) {
    if (!f.文件 || f.等级 === '留意') continue;
    const entry = hits.get(f.文件) ?? { worst: f.等级, lines: new Map<number, Level>() };
    if (f.行 !== null && !entry.lines.has(f.行)) entry.lines.set(f.行, f.等级);
    hits.set(f.文件, entry);
  }

  const files = [...report.文件]
    .sort((a, b) => Number(hits.has(b)) - Number(hits.has(a)))
    .slice(0, MAX_PAGES);

  ctx.save();
  ctx.fillStyle = '#EDF3FF';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 14);
  ctx.fill();

  const area = { x: x + 12, y: y + 12, w: w - 24, h: h - 24 };
  const n = Math.max(1, files.length);
  let cols = 1;
  let best = 0;
  for (let c = 1; c <= n; c++) {
    const size = Math.min(area.w / c, (area.h / Math.ceil(n / c)) * 0.85);
    if (size > best) {
      best = size;
      cols = c;
    }
  }
  const cellW = area.w / cols;
  const cellH = area.h / Math.ceil(n / cols);
  const pageW = Math.min(cellW - 10, cellH * 0.8);
  const pageH = cellH - 10;
  const pad = Math.max(5, pageW * 0.1);
  const labelH = Math.min(18, pageH * 0.2);

  files.forEach((path, i) => {
    const hit = hits.get(path);
    const text = report.fileContents[path];

    ctx.save();
    ctx.translate(
      area.x + cellW * ((i % cols) + 0.5) - pageW / 2,
      area.y + cellH * (Math.floor(i / cols) + 0.5) - pageH / 2,
    );

    ctx.beginPath();
    ctx.roundRect(0, 0, pageW, pageH, 6);
    ctx.shadowColor = 'rgba(22, 70, 160, 0.18)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    if (hit) {
      ctx.strokeStyle = HIT[hit.worst];
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // 文件类型标签
    ctx.fillStyle = pageColor(path);
    ctx.beginPath();
    ctx.roundRect(pad, pageH - pad - labelH, pageW - pad * 2, labelH, 4);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${labelH * 0.66}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pageLabel(path), pageW / 2, pageH - pad - labelH / 2 + 0.5, pageW - pad * 2 - 4);

    if (text !== undefined) {
      const lines = text.split('\n');
      const innerW = pageW - pad * 2;
      const innerH = pageH - pad * 3 - labelH;
      const step = pageW > 70 ? 7 : 5;
      const rows = Math.min(lines.length, Math.max(1, Math.floor(innerH / step)));
      const perRow = lines.length / rows;
      for (let r = 0; r < rows; r++) {
        const from = Math.floor(r * perRow);
        const to = Math.max(from + 1, Math.floor((r + 1) * perRow));
        const line = lines[from];
        let level: Level | undefined;
        for (let l = from + 1; l <= to; l++) {
          const found = hit?.lines.get(l);
          if (found && level !== '高危') level = found;
        }
        if (!level && !line.trim()) continue;
        const indent = level ? 0 : Math.min(0.4, (line.length - line.trimStart().length) / 40);
        const len = level ? 1 : Math.max(0.12, Math.min(1 - indent, line.trim().length / 60));
        ctx.fillStyle = level ? HIT[level] : '#C9D7EE';
        ctx.beginPath();
        ctx.roundRect(pad + indent * innerW, pad + r * step, len * innerW, step * (level ? 0.62 : 0.42), 2);
        ctx.fill();
      }
    }
    ctx.restore();
  });
  ctx.restore();
}
