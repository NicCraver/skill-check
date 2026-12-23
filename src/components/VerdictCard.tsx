import type { ScanReport } from '../engine/types.ts';

interface VerdictCardProps {
  report: ScanReport;
}

export function VerdictCard({ report }: VerdictCardProps) {
  const highCount = report.问题.filter((f) => f.等级 === '高危').length;
  const medCount = report.问题.filter((f) => f.等级 === '可疑').length;
  const lowCount = report.问题.filter((f) => f.等级 === '留意').length;

  const tone =
    report.结论码 === 2
      ? {
          cls: 'tone-high',
          stamp: '拦截建议',
          headline: '🔴 别装',
          sub: '检出高危风险项，不建议安装',
        }
      : report.结论码 === 1
        ? {
            cls: 'tone-med',
            stamp: '建议复核',
            headline: '🟡 先别急',
            sub: '存在可疑项，请逐条核对代码后再决定',
          }
        : {
            cls: 'tone-ok',
            stamp: '初步通过',
            headline: '🟢 没扫出明显问题',
            sub: '静态扫描不保证绝对安全，安装前仍要看一眼 SKILL.md',
          };

  // Top findings to summarize inside the X-ready screenshot card
  const cardHighlights = report.问题
    .filter((f) => f.等级 === '高危' || f.等级 === '可疑')
    .slice(0, 3);
  const moreRiskCount = highCount + medCount - cardHighlights.length;

  return (
    <section
      className={`verdict-slip ${tone.cls}`}
      aria-label="Skill 体检结果卡"
      data-testid="verdict-card"
    >
      <div className="slip-head">
        <span>SKILL 体检单 · 本地静态扫描</span>
        <span className="slip-stamp">{tone.stamp}</span>
      </div>

      <div className="slip-body">
        <div className="slip-verdict-row">
          <h2 className="slip-verdict-main" data-testid="verdict-headline">
            {tone.headline}
          </h2>
        </div>
        <p className="slip-verdict-sub">{tone.sub}</p>

        <div className="slip-target-box">
          <div className="slip-skill-name">{report.skillName}</div>
          <div className="slip-source-line">
            {report.仓库信息
              ? `${report.仓库信息.仓库} · ★${report.仓库信息.星.toLocaleString()} · 扫描 ${report.文件数} 个文件`
              : `${report.来源} · 扫描 ${report.文件数} 个文件`}
          </div>
        </div>

        <div className="slip-metrics">
          <div className={`metric-box ${highCount > 0 ? 'active-high' : ''}`}>
            <div className="metric-num" data-testid="count-high">
              {highCount}
            </div>
            <div className="metric-label">高危</div>
          </div>
          <div className={`metric-box ${medCount > 0 ? 'active-med' : ''}`}>
            <div className="metric-num" data-testid="count-med">
              {medCount}
            </div>
            <div className="metric-label">可疑</div>
          </div>
          <div className={`metric-box ${lowCount > 0 ? 'active-low' : ''}`}>
            <div className="metric-num" data-testid="count-low">
              {lowCount}
            </div>
            <div className="metric-label">留意</div>
          </div>
        </div>

        <div className="slip-highlights">
          {cardHighlights.length > 0 ? (
            <>
              {cardHighlights.map((f, idx) => (
                <div key={idx} className="slip-hl-item">
                  <span className={`slip-hl-badge ${f.等级 === '高危' ? 'high' : 'med'}`}>
                    {f.等级}
                  </span>
                  <span>
                    <strong>{f.类别}</strong>：{f.说明}
                  </span>
                </div>
              ))}
              {moreRiskCount > 0 && (
                <div className="slip-hl-item" style={{ color: 'var(--ink-muted)', fontSize: '12px' }}>
                  另有 {moreRiskCount} 条高危/可疑命中，见下方明细
                </div>
              )}
            </>
          ) : (
            <div className="slip-hl-clean">
              {lowCount > 0
                ? `未命中高危或可疑项（有 ${lowCount} 条常规留意，建议顺手看一眼）`
                : `已扫描 ${report.文件数} 个文件，未命中高危、可疑或留意规则`}
            </div>
          )}
        </div>
      </div>

      <div className="slip-foot">
        <span>全程在浏览器本地运行 · 文件不上传</span>
        <span>静态扫描不保证安全</span>
      </div>
    </section>
  );
}
