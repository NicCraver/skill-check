import type { ScanReport } from '../engine/types.ts';

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const ch of text) {
    const test = cur + ch;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = ch;
      if (lines.length === maxLines) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = last.slice(0, Math.max(1, last.length - 1)) + '…';
        return lines;
      }
    } else {
      cur = test;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Render a crisp 2x PNG verdict card optimized for mobile X posts.
 */
export function downloadVerdictCardPng(report: ScanReport): void {
  const scale = 2;
  const W = 420;
  const pad = 20;

  const highCount = report.问题.filter((f) => f.等级 === '高危').length;
  const medCount = report.问题.filter((f) => f.等级 === '可疑').length;
  const lowCount = report.问题.filter((f) => f.等级 === '留意').length;

  const tone =
    report.结论码 === 2
      ? {
          color: '#C81E1E',
          bg: '#FEF2F2',
          border: '#F8B4B4',
          stamp: '拦截建议',
          headline: '🔴 别装',
          sub: '检出高危风险项，不建议安装',
        }
      : report.结论码 === 1
        ? {
            color: '#B45309',
            bg: '#FFFBEB',
            border: '#FCD34D',
            stamp: '建议复核',
            headline: '🟡 先别急',
            sub: '存在可疑项，请逐条核对后再决定',
          }
        : {
            color: '#046C4E',
            bg: '#ECFDF5',
            border: '#84E1BC',
            stamp: '初步通过',
            headline: '🟢 没扫出明显问题',
            sub: '仍建议安装前看一眼 SKILL.md',
          };

  const topFindings = report.问题.filter((f) => f.等级 === '高危' || f.等级 === '可疑').slice(0, 3);
  const extraHeight = topFindings.length > 0 ? 22 + topFindings.length * 36 : 36;
  const H = 372 + extraHeight;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.scale(scale, scale);

  const fontSans =
    "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', -apple-system, sans-serif";
  const fontMono = "'SF Mono', 'JetBrains Mono', 'Consolas', monospace";

  // Outer tray background
  ctx.fillStyle = '#ECEFF2';
  ctx.fillRect(0, 0, W, H);

  // Inner card
  const cx = 14;
  const cy = 14;
  const cw = W - 28;
  const ch = H - 28;

  ctx.save();
  drawRoundedRect(ctx, cx, cy, cw, ch, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#D5DCE3';
  ctx.stroke();
  ctx.clip();

  // Left diagnostic rail
  ctx.fillStyle = tone.color;
  ctx.fillRect(cx, cy, 6, ch);

  // Header strip
  ctx.fillStyle = '#F5F7F9';
  ctx.fillRect(cx + 6, cy, cw - 6, 40);
  ctx.strokeStyle = '#D5DCE3';
  ctx.beginPath();
  ctx.moveTo(cx + 6, cy + 40);
  ctx.lineTo(cx + cw, cy + 40);
  ctx.stroke();

  ctx.fillStyle = '#5B6675';
  ctx.font = `600 11.5px ${fontMono}`;
  ctx.fillText('SKILL 体检单 · 本地静态扫描', cx + pad, cy + 25);

  // Stamp badge
  ctx.font = `700 11.5px ${fontSans}`;
  const stampW = ctx.measureText(tone.stamp).width + 16;
  const stampX = cx + cw - 16 - stampW;
  drawRoundedRect(ctx, stampX, cy + 10, stampW, 21, 4);
  ctx.fillStyle = tone.bg;
  ctx.fill();
  ctx.strokeStyle = tone.color;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = tone.color;
  ctx.fillText(tone.stamp, stampX + 8, cy + 24.5);

  // Verdict headline
  let y = cy + 78;
  ctx.fillStyle = tone.color;
  ctx.font = `800 26px ${fontSans}`;
  ctx.fillText(tone.headline, cx + pad, y);

  y += 24;
  ctx.fillStyle = '#334155';
  ctx.font = `500 13px ${fontSans}`;
  ctx.fillText(tone.sub, cx + pad, y);

  // Target box
  y += 16;
  const boxW = cw - pad - 16;
  drawRoundedRect(ctx, cx + pad, y, boxW, 60, 10);
  ctx.fillStyle = '#F5F7F9';
  ctx.fill();
  ctx.strokeStyle = '#D5DCE3';
  ctx.stroke();

  ctx.fillStyle = '#111418';
  ctx.font = `700 15.5px ${fontSans}`;
  const nameLines = wrapText(ctx, report.skillName, boxW - 22, 1);
  ctx.fillText(nameLines[0] ?? report.skillName, cx + pad + 11, y + 25);

  ctx.fillStyle = '#5B6675';
  ctx.font = `400 11.5px ${fontMono}`;
  const metaText = report.仓库信息
    ? `${report.仓库信息.仓库}  ★${report.仓库信息.星}  文件 ${report.文件数}`
    : `${report.来源}  ·  文件 ${report.文件数}`;
  const metaLines = wrapText(ctx, metaText, boxW - 22, 1);
  ctx.fillText(metaLines[0] ?? metaText, cx + pad + 11, y + 46);

  // 3 metric boxes
  y += 74;
  const gap = 8;
  const mw = (boxW - gap * 2) / 3;
  const metrics = [
    { label: '高危', count: highCount, fg: '#C81E1E', bg: '#FEF2F2', bd: '#F8B4B4' },
    { label: '可疑', count: medCount, fg: '#B45309', bg: '#FFFBEB', bd: '#FCD34D' },
    { label: '留意', count: lowCount, fg: '#111418', bg: '#F1F5F9', bd: '#CBD5E1' },
  ];
  metrics.forEach((m, i) => {
    const mx = cx + pad + i * (mw + gap);
    drawRoundedRect(ctx, mx, y, mw, 58, 9);
    ctx.fillStyle = m.count > 0 ? m.bg : '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = m.count > 0 ? m.bd : '#D5DCE3';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = m.count > 0 ? m.fg : '#8B95A5';
    ctx.font = `800 22px ${fontSans}`;
    ctx.fillText(String(m.count), mx + mw / 2, y + 30);

    ctx.fillStyle = '#5B6675';
    ctx.font = `600 11.5px ${fontSans}`;
    ctx.fillText(m.label, mx + mw / 2, y + 48);
  });
  ctx.textAlign = 'left';

  // Highlights
  y += 74;
  ctx.strokeStyle = '#D5DCE3';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(cx + pad, y);
  ctx.lineTo(cx + cw - 16, y);
  ctx.stroke();
  ctx.setLineDash([]);

  y += 22;
  if (topFindings.length > 0) {
    for (const f of topFindings) {
      const isHigh = f.等级 === '高危';
      drawRoundedRect(ctx, cx + pad, y - 13, 36, 18, 4);
      ctx.fillStyle = isHigh ? '#FEF2F2' : '#FFFBEB';
      ctx.fill();
      ctx.strokeStyle = isHigh ? '#F8B4B4' : '#FCD34D';
      ctx.stroke();

      ctx.fillStyle = isHigh ? '#C81E1E' : '#B45309';
      ctx.font = `700 10.5px ${fontSans}`;
      ctx.fillText(f.等级, cx + pad + 7, y);

      ctx.fillStyle = '#111418';
      ctx.font = `500 12.5px ${fontSans}`;
      const lineTxt = `${f.类别}：${f.说明}`;
      const wrapped = wrapText(ctx, lineTxt, boxW - 46, 1);
      ctx.fillText(wrapped[0] ?? lineTxt, cx + pad + 44, y);
      y += 32;
    }
  } else {
    ctx.fillStyle = '#046C4E';
    ctx.font = `600 13px ${fontSans}`;
    const cleanNote =
      lowCount > 0
        ? `已扫 ${report.文件数} 个文件，未命中高危/可疑项（有 ${lowCount} 条常规留意）`
        : `已扫 ${report.文件数} 个文件，未命中高危/可疑规则`;
    ctx.fillText(cleanNote, cx + pad, y);
  }

  // Footer strip
  const fy = cy + ch - 36;
  ctx.fillStyle = '#F5F7F9';
  ctx.fillRect(cx + 6, fy, cw - 6, 36);
  ctx.strokeStyle = '#D5DCE3';
  ctx.beginPath();
  ctx.moveTo(cx + 6, fy);
  ctx.lineTo(cx + cw, fy);
  ctx.stroke();

  ctx.fillStyle = '#5B6675';
  ctx.font = `500 11px ${fontSans}`;
  ctx.fillText('纯浏览器本地扫描 · 文件不上传 · 静态检测不保证绝对安全', cx + pad, fy + 22);

  ctx.restore();

  const safeSlug = report.skillName.replace(/[^a-zA-Z0-9\u4e00-\u9fff._-]+/g, '-').slice(0, 40) || 'skill';
  const a = document.createElement('a');
  a.download = `skill-check-${safeSlug}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
}
