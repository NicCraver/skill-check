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
    <>
      <section className="wrap samples" aria-labelledby="samples-title">
        <div className="samples-head">
          <h2 id="samples-title">看看恶意 Skill 都怎么害人</h2>
          <p>5 种常见攻击手法，内置无害演示样本（域名与 IP 均为文档保留段），点一下就能看它过机。</p>
        </div>

        <div className="samples-grid">
          {MALICIOUS_SAMPLES.map((sample) => {
            const isActive = activeSampleId === sample.id;
            return (
              <button
                key={sample.id}
                type="button"
                className="parcel"
                aria-current={isActive || undefined}
                disabled={disabled}
                onClick={() => onSelectMalicious(sample)}
                data-testid={`sample-${sample.id}`}
              >
                <span className="parcel-film">
                  <img src={`/img/${sample.id}.avif`} alt="" width={480} height={480} loading="lazy" />
                  <img
                    className="parcel-xray"
                    src={`/img/${sample.id}-xray.avif`}
                    alt=""
                    width={480}
                    height={480}
                    loading="lazy"
                  />
                  <span className="parcel-beam" />
                </span>
                <span className="parcel-text">
                  <span className={`parcel-tag ${sample.expectedTone}`}>{sample.tag}</span>
                  <span className="parcel-title">{sample.title}</span>
                  <span className="parcel-desc">{sample.howItHarms}</span>
                  <span className="parcel-cta">{isActive ? '正在查看' : '查看体检结果'}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="wrap real" aria-labelledby="real-title">
        <div className="real-head">
          <h2 id="real-title">真实热门 Skill 现场实测</h2>
          <p>点击后直接从 GitHub 实时拉取最新源码并在浏览器本地扫描。</p>
        </div>

        <ul className="real-list">
          {REAL_SKILL_EXAMPLES.map((ex) => {
            const isActive = activeRealId === ex.id;
            return (
              <li key={ex.id}>
                <button
                  type="button"
                  className="real-row"
                  aria-current={isActive || undefined}
                  disabled={disabled}
                  onClick={() => onSelectReal(ex)}
                  data-testid={`real-${ex.id}`}
                >
                  <span className="real-name">{ex.name}</span>
                  <span className="real-desc">{ex.desc}</span>
                  <span className="real-org">{ex.org}</span>
                  <span className="real-cta">{isActive ? '当前' : '实测'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
