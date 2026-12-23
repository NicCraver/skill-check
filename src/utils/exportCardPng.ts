import type { ScanReport } from '../engine/types.ts';
import { drawXray } from './drawXray.ts';
import { VERDICT_TONES } from './verdictTone.ts';

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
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

/**
 * Render a crisp 2x PNG verdict card optimized for mobile X posts.
 */
export async function downloadVerdictCardPng(report: ScanReport): Promise<void> {
  const scale = 2;
  const W = 420;
  const pad = 24;
  const inner = W - pad * 2;

  const highCount = report.问题.filter((f) => f.等级 === '高危').length;
  const medCount = report.问题.filter((f) => f.等级 === '可疑').length;
  const lowCount = report.问题.filter((f) => f.等级 === '留意').length;
  const tone = VERDICT_TONES[report.结论码];
  const topFindings = report.问题.filter((f) => f.等级 === '高危' || f.等级 === '可疑').slice(0, 3);

  const headH = 212;
  const filmH = 200;
  const extraRows = topFindings.length || (lowCount > 0 ? 1 : 0);
  const H = headH + 62 + filmH + 72 + (extraRows > 0 ? 14 + extraRows * 27 : 0) + 44;

  // 插图加载失败不影响导出，只是少一张图
  const art = new Image();
  art.src = tone.img;
  await art.decode().catch(() => {});

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);

  const font = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif";
  const ink = '#0B1530';
  const muted = '#4D5D7C';
  const high = '#C81E15';
  const med = '#935300';

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  // 结论
  const glow = ctx.createLinearGradient(0, 0, 0, headH);
  glow.addColorStop(0, tone.soft);
  glow.addColorStop(1, '#FFFFFF');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, headH);
  if (art.naturalWidth > 0) ctx.drawImage(art, W - 204, 6, 196, 196);

  ctx.font = `600 14px ${font}`;
  ctx.fillStyle = tone.text;
  ctx.beginPath();
  ctx.roundRect(pad, 24, ctx.measureText(tone.stamp).width + 20, 28, 6);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(tone.stamp, pad + 10, 43);

  ctx.fillStyle = tone.text;
  if (tone.headline.length > 1) {
    ctx.font = `600 42px ${font}`;
    tone.headline.forEach((l, i) => ctx.fillText(l, pad - 2, 106 + i * 50));
  } else {
    ctx.font = `600 ${tone.headline[0].length > 2 ? 58 : 80}px ${font}`;
    ctx.fillText(tone.headline[0], pad - 3, 140);
  }
  ctx.fillStyle = ink;
  ctx.font = `400 15px ${font}`;
  ctx.fillText(tone.sub, pad, 192);

  // 目标
  let y = headH + 22;
  ctx.font = `600 20px ${font}`;
  ctx.fillText(wrapText(ctx, report.skillName, inner, 1)[0] ?? '', pad, y);
  y += 23;
  ctx.fillStyle = muted;
  ctx.font = `400 14px ${font}`;
  const metaText = report.仓库信息
    ? `${report.仓库信息.仓库} · ★${report.仓库信息.星.toLocaleString()} · 扫描 ${report.文件数} 个文件`
    : `${report.来源} · 扫描 ${report.文件数} 个文件`;
  ctx.fillText(wrapText(ctx, metaText, inner, 1)[0] ?? '', pad, y);

  // 文件缩略图
  y += 17;
  drawXray(ctx, report, pad, y, inner, filmH);

  // 三个计数
  y += filmH + 12;
  const tileW = (inner - 16) / 3;
  [
    { label: '高危', count: highCount, color: high, tint: '#FFE9E7' },
    { label: '可疑', count: medCount, color: med, tint: '#FFF3DA' },
    { label: '留意', count: lowCount, color: ink, tint: '#E6EEFC' },
  ].forEach((m, i) => {
    const mx = pad + i * (tileW + 8);
    ctx.fillStyle = m.count > 0 ? m.tint : '#F3F7FF';
    ctx.beginPath();
    ctx.roundRect(mx, y, tileW, 48, 10);
    ctx.fill();
    ctx.fillStyle = m.count > 0 ? m.color : muted;
    ctx.font = `400 15px ${font}`;
    ctx.fillText(m.label, mx + 14, y + 32);
    ctx.font = `600 26px ${font}`;
    ctx.textAlign = 'right';
    ctx.fillText(String(m.count), mx + tileW - 14, y + 34);
    ctx.textAlign = 'left';
  });

  // 重点命中
  y += 82;
  for (const f of topFindings) {
    ctx.fillStyle = f.等级 === '高危' ? high : med;
    ctx.font = `600 15px ${font}`;
    ctx.fillText(f.类别, pad, y);
    ctx.fillStyle = ink;
    ctx.font = `400 15px ${font}`;
    ctx.fillText(wrapText(ctx, f.说明, inner - 102, 1)[0] ?? '', pad + 102, y);
    y += 27;
  }
  if (topFindings.length === 0 && lowCount > 0) {
    ctx.fillStyle = ink;
    ctx.font = `400 15px ${font}`;
    ctx.fillText(`有 ${lowCount} 条常规留意，建议顺手看一眼`, pad, y);
  }

  ctx.fillStyle = muted;
  ctx.font = `400 13px ${font}`;
  ctx.fillText('全程在浏览器本地运行，文件不上传。静态扫描不保证安全。', pad, H - 18);

  const safeSlug = report.skillName.replace(/[^a-zA-Z0-9\u4e00-\u9fff._-]+/g, '-').slice(0, 40) || 'skill';
  const a = document.createElement('a');
  a.download = `skill-check-${safeSlug}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
}
