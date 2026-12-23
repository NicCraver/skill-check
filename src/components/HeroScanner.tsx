import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { MALICIOUS_SAMPLES } from '../engine/sample.ts';
import type { ScanReport } from '../engine/types.ts';
import { VERDICT_TONES } from '../utils/verdictTone.ts';

interface HeroScannerProps {
  scanning: boolean;
  /** 正在检测的内置样本；null 表示用户自己的 Skill */
  sampleId: string | null;
  verdict: ScanReport['结论码'] | null;
}

/** 首屏安检机：空闲时轮播样本过机，检测时送入当前包裹，出结果后屏幕和顶灯显示结论。 */
export function HeroScanner({ scanning, sampleId, verdict }: HeroScannerProps) {
  const [turn, setTurn] = useState(0);
  const rideRef = useRef<HTMLImageElement>(null);

  // 首屏是预渲染的 HTML，动画可能在 JS 接管前就播完了，补上错过的 onAnimationEnd
  useEffect(() => {
    if (rideRef.current?.getAnimations().some((a) => a.playState === 'finished')) setTurn(1);
  }, []);

  const idleSample = MALICIOUS_SAMPLES[turn % MALICIOUS_SAMPLES.length];
  const tone = !scanning && verdict !== null ? VERDICT_TONES[verdict] : null;
  const state = scanning ? 'scanning' : tone ? 'done' : 'idle';
  const parcel = scanning ? (sampleId ?? 'skill') : idleSample.id;

  return (
    <div
      className={`scanner is-${state}`}
      style={tone ? ({ '--lamp': tone.bg } as CSSProperties) : undefined}
      aria-hidden="true"
    >
      <img className="scanner-body" src="/img/scanner-800.avif"
        srcSet="/img/scanner-800.avif 800w, /img/scanner-1536.avif 1536w"
        sizes="(max-width: 760px) 100vw, 760px"
        fetchPriority="high" alt="" width={1920} height={900} />
      <span className="lamp lamp-a" />
      <span className="lamp lamp-b" />
      <span className="tunnel" />

      {!tone && (
        <img
          key={`${state}-${parcel}-${turn}`}
          ref={rideRef}
          className="ride"
          src={`/img/${parcel}.avif`}
          alt=""
          onAnimationEnd={state === 'idle' ? () => setTurn((t) => t + 1) : undefined}
        />
      )}

      <div className="monitor" style={tone ? { background: tone.bg, color: tone.fg } : undefined}>
        {tone ? (
          <strong className={tone.headline.length > 1 ? 'long' : undefined}>
            {tone.headline.map((l) => (
              <span key={l}>{l}</span>
            ))}
          </strong>
        ) : (
          <div className="monitor-feed" key={`${state}-${parcel}-${turn}`}>
            <img src={`/img/${parcel === 'skill' ? 'skill' : `${parcel}-xray`}.avif`} alt="" />
            <span className="monitor-beam" />
            <em className={state === 'idle' ? idleSample.expectedTone : undefined}>
              {state === 'idle' ? idleSample.tag : '扫描中'}
            </em>
          </div>
        )}
      </div>
    </div>
  );
}
