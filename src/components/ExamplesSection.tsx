import {
  MALICIOUS_SAMPLES,
  REAL_SKILL_EXAMPLES,
  type MaliciousSampleMeta,
  type RealSkillExample,
} from '../engine/sample.ts';

interface ExamplesSectionProps {
  activeSampleId: string | null;
  activeRealId: string | null;
  disabled: boolean;
  onSelectMalicious: (sample: MaliciousSampleMeta) => void;
  onSelectReal: (example: RealSkillExample) => void;
}

export function ExamplesSection({
  activeSampleId,
  activeRealId,
  disabled,
  onSelectMalicious,
  onSelectReal,
}: ExamplesSectionProps) {
  return (
    <section className="examples-section" aria-label="示例库">
      <div className="examples-group">
        <div className="examples-head">
          <div>
            <h2 className="examples-title">看看恶意 Skill 都怎么害人</h2>
            <p className="examples-sub">
              5 种常见攻击手法，内置无害演示样本（域名与 IP 均为文档保留段），点一下秒出体检结果。
            </p>
          </div>
          <span className="examples-pill-danger">内置样本 · 秒开</span>
        </div>

        <div className="sample-grid">
          {MALICIOUS_SAMPLES.map((sample) => {
            const isActive = activeSampleId === sample.id;
            return (
              <button
                key={sample.id}
                type="button"
                className={`sample-card tone-${sample.expectedTone} ${isActive ? 'active' : ''}`}
                disabled={disabled}
                onClick={() => onSelectMalicious(sample)}
                data-testid={`sample-${sample.id}`}
              >
                <div className="sample-card-top">
                  <span className={`sample-tag ${sample.expectedTone}`}>
                    {sample.expectedTone === 'high' ? '🔴 ' : '🟡 '}
                    {sample.tag}
                  </span>
                  <span className="sample-cta">{isActive ? '当前查看' : '点此体检 →'}</span>
                </div>
                <div className="sample-card-title">{sample.title}</div>
                <p className="sample-card-desc">{sample.howItHarms}</p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="examples-group">
        <div className="examples-head">
          <div>
            <h2 className="examples-title">真实热门 Skill 现场实测</h2>
            <p className="examples-sub">
              点击后直接从 GitHub 实时拉取最新源码并在浏览器本地扫描。
            </p>
          </div>
          <span className="examples-pill-live">GitHub 实时拉取</span>
        </div>

        <div className="real-grid">
          {REAL_SKILL_EXAMPLES.map((ex) => {
            const isActive = activeRealId === ex.id;
            return (
              <button
                key={ex.id}
                type="button"
                className={`real-card ${isActive ? 'active' : ''}`}
                disabled={disabled}
                onClick={() => onSelectReal(ex)}
                data-testid={`real-${ex.id}`}
              >
                <div className="real-card-top">
                  <span className="real-org">{ex.org}</span>
                  <span className="real-cta">{isActive ? '当前' : '实测 →'}</span>
                </div>
                <div className="real-name">{ex.name}</div>
                <div className="real-desc">{ex.desc}</div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
