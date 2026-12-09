import type { AnimationType, RateFunc } from '../types';

/**
 * 速率语义的本地实现（对齐 Manim 的 rate_func）：
 * smoothstep / easeOutBack / 往返，渲染层和镜头补间共用这一份。
 */
export function easeSmooth(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

export function easeOutBack(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

/** there_and_back：去了再回来，用于"强调一下" */
export function easeThereAndBack(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? easeSmooth(x * 2) : easeSmooth((1 - x) * 2);
}

export function easeByRate(t: number, rate: RateFunc = 'smooth'): number {
  switch (rate) {
    case 'linear':
      return Math.max(0, Math.min(1, t));
    case 'bounce':
      return easeOutBack(t);
    case 'there_and_back':
      return easeThereAndBack(t);
    case 'smooth':
    default:
      return easeSmooth(t);
  }
}

/** 入场动画的默认速率：回弹用在"出现"，smooth 用在淡入/描线 */
export function defaultEntranceRate(type: AnimationType): RateFunc {
  return type === 'scale' || type === 'move' ? 'bounce' : 'smooth';
}

export const RATE_CSS_TIMING: Record<RateFunc, string> = {
  smooth: 'cubic-bezier(0.4, 0, 0.2, 1)',
  bounce: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  there_and_back: 'cubic-bezier(0.4, 0, 0.2, 1)',
  linear: 'linear'
};

export function rateToCssTiming(rate: RateFunc = 'smooth'): string {
  return RATE_CSS_TIMING[rate] ?? RATE_CSS_TIMING.smooth;
}
