import type { ScanReport } from '../engine/types.ts';

export interface VerdictTone {
  cls: string;
  stamp: string;
  /** 每项一行 */
  headline: string[];
  sub: string;
  img: string;
  /** 安检机屏幕：实底 + 字色 */
  bg: string;
  fg: string;
  /** 结果卡：浅底 + 标题色 */
  soft: string;
  text: string;
}

/** 结果卡、导出 PNG 和首屏安检机共用的结论文案和配色 */
export const VERDICT_TONES: Record<ScanReport['结论码'], VerdictTone> = {
  2: {
    cls: 'tone-high',
    stamp: '拦截建议',
    headline: ['别装'],
    sub: '检出高危风险项，不建议安装',
    img: '/img/verdict-high.avif',
    bg: '#DC2A20',
    fg: '#FFFFFF',
    soft: '#FFDEDA',
    text: '#C81E15',
  },
  1: {
    cls: 'tone-med',
    stamp: '建议复核',
    headline: ['先别急'],
    sub: '有可疑项，逐条核对再决定',
    img: '/img/verdict-med.avif',
    bg: '#FFB020',
    fg: '#0B1530',
    soft: '#FFE9BF',
    text: '#8A4B00',
  },
  0: {
    cls: 'tone-ok',
    stamp: '初步通过',
    headline: ['没扫出', '明显问题'],
    sub: '安装前仍要看一眼 SKILL.md',
    img: '/img/verdict-ok.avif',
    bg: '#0E7D57',
    fg: '#FFFFFF',
    soft: '#CFF5E3',
    text: '#0B6B4A',
  },
};
