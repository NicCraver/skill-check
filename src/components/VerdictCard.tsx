import { useEffect, useRef, type CSSProperties } from 'react';
import type { ScanReport } from '../engine/types.ts';
import { drawXray, MAX_PAGES } from '../utils/drawXray.ts';
import { VERDICT_TONES } from '../utils/verdictTone.ts';

interface VerdictCardProps {
  report: ScanReport;
}

const FILM_W = 372;
const FILM_H = 200;

export function VerdictCard({ report }: VerdictCardProps) {
  const filmRef = useRef<HTMLCanvasElement>(null);

  const highCount = report.问题.filter((f) => f.等级 === '高危').length;
  const medCount = report.问题.filter((f) => f.等级 === '可疑').length;
  const lowCount = report.问题.filter((f) => f.等级 === '留意').length;
  const tone = VERDICT_TONES[report.结论码];

  useEffect(() => {
    const canvas = filmRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const scale = Math.max(2, window.devicePixelRatio || 1);
    canvas.width = FILM_W * scale;
    canvas.height = FILM_H * scale;
    ctx.scale(scale, scale);
    drawXray(ctx, report, 0, 0, FILM_W, FILM_H);
  }, [report]);

  // Top findings to summarize inside the X-ready screenshot card
  const cardHighlights = report.问题.filter((f) => f.等级 === '高危' || f.等级 === '可疑').slice(0, 3);
  const moreRiskCount = highCount + medCount - cardHighlights.length;

  return (
    <section
      className={`verdict ${tone.cls}`}
      style={{ '--soft': tone.soft, '--tone': tone.text } as CSSProperties}
      aria-label="Skill 体检结果卡"
      data-testid="verdict-card"
    >
      <div className="verdict-head">
        <img src={tone.img} alt="" width={480} height={480} />
        <span className="verdict-stamp">{tone.stamp}</span>
        <h2 className="verdict-headline" data-testid="verdict-headline">
          {tone.headline.map((l) => (
            <span key={l}>{l}</span>
          ))}
        </h2>
        <p className="verdict-sub">{tone.sub}</p>
      </div>

      <div className="verdict-target">
        <div className="verdict-name">{report.skillName}</div>
        <div className="verdict-source">
          {report.仓库信息
            ? `${report.仓库信息.仓库} · ★${report.仓库信息.星.toLocaleString()} · 扫描 ${report.文件数} 个文件`
            : `${report.来源} · 扫描 ${report.文件数} 个文件`}
        </div>
      </div>

      <div className="film">
        <div className="film-screen" key={report.来源 + report.skillName}>
          <canvas
            ref={filmRef}
            role="img"
            aria-label={`文件缩略图：${report.文件数} 个文件，命中高危或可疑的行已标出`}
            style={{ aspectRatio: `${FILM_W} / ${FILM_H}` }}
          />
          <span className="film-beam" aria-hidden="true" />
        </div>
        {report.文件.length > MAX_PAGES && (
          <p className="film-note">只展示 {MAX_PAGES} 个文件，有命中的优先</p>
        )}
      </div>

      <dl className="counts">
        <div className={highCount > 0 ? 'count high' : 'count'}>
          <dt>高危</dt>
          <dd data-testid="count-high">{highCount}</dd>
        </div>
        <div className={medCount > 0 ? 'count med' : 'count'}>
          <dt>可疑</dt>
          <dd data-testid="count-med">{medCount}</dd>
        </div>
        <div className={lowCount > 0 ? 'count low' : 'count'}>
          <dt>留意</dt>
          <dd data-testid="count-low">{lowCount}</dd>
        </div>
      </dl>

      {cardHighlights.length > 0 ? (
        <ul className="verdict-highlights">
          {cardHighlights.map((f, idx) => (
            <li key={idx} className={f.等级 === '高危' ? 'high' : 'med'}>
              <strong>{f.类别}</strong>
              <span>{f.说明}</span>
            </li>
          ))}
          {moreRiskCount > 0 && <li className="more">另有 {moreRiskCount} 条高危/可疑命中，见检出明细</li>}
        </ul>
      ) : (
        lowCount > 0 && <p className="verdict-highlights">有 {lowCount} 条常规留意，建议顺手看一眼</p>
      )}

      <p className="verdict-foot">全程在浏览器本地运行，文件不上传。静态扫描不保证安全。</p>
    </section>
  );
}
