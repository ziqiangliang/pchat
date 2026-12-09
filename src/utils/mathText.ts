/**
 * 轻量数学文本：不引 MathJax/KaTeX，只把「上下标 + 常用希腊字母/运算符」
 * 解析成若干 run，交给 SVG 用 tspan 排版。
 *
 * 支持的写法：
 *   x^{2} / x^2 / a_{n} / a_n
 *   \alpha \beta \theta \pi …（希腊字母）
 *   \times \pm \le \ge \ne \infty \sum \to \Rightarrow …
 *   \sqrt{x} → √x，\{ \} → 字面花括号
 */
import type { Node } from '../types';

export type MathScript = 'base' | 'sup' | 'sub';

export interface MathRun {
  text: string;
  script: MathScript;
}

/** 上下标相对基准字号的比例与基线偏移（em） */
export const MATH_SCRIPT_SCALE = 0.68;
export const MATH_SUP_SHIFT = -0.42;
export const MATH_SUB_SHIFT = 0.22;

const SYMBOLS: Record<string, string> = {
  // 希腊字母
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ',
  mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ',
  phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ',
  Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  // 运算符与关系
  times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', ast: '∗',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
  propto: '∝', sim: '∼', cong: '≅',
  infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  sqrt: '√', degree: '°', angle: '∠', triangle: '△', perp: '⊥', parallel: '∥',
  // 箭头与集合
  to: '→', rightarrow: '→', Rightarrow: '⇒', leftarrow: '←', leftrightarrow: '↔',
  mapsto: '↦', implies: '⟹',
  because: '∵', therefore: '∴', forall: '∀', exists: '∃',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', cup: '∪', cap: '∩',
  emptyset: '∅', neg: '¬', land: '∧', lor: '∨'
};

/** 去掉 `$...$` 包裹，数学节点两种写法都认 */
export function normalizeMathLabel(label: string | undefined | null): string {
  const text = (label ?? '').trim();
  if (text.length >= 2 && text.startsWith('$') && text.endsWith('$')) {
    return text.slice(1, -1);
  }
  return text;
}

export function isMathLabel(label: string | undefined | null): boolean {
  const text = (label ?? '').trim();
  return text.length >= 3 && text.startsWith('$') && text.endsWith('$');
}

export function isMathNode(node: Pick<Node, 'type' | 'label'>): boolean {
  if (node.type === 'math') return true;
  return isMathLabel(node.label);
}

/** 读取 `^` / `_` 后面的一个参数：`{...}` 整组，或单个字符 */
function readGroup(input: string, start: number): { text: string; next: number } {
  if (input[start] === '{') {
    let depth = 1;
    let index = start + 1;
    let text = '';

    while (index < input.length && depth > 0) {
      const char = input[index];
      if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
      if (depth > 0) text += char;
      index += 1;
    }

    return { text, next: Math.min(input.length, index + 1) };
  }

  if (start >= input.length) return { text: '', next: start };

  const chars = Array.from(input.slice(start));
  const single = chars[0] ?? '';
  return { text: single, next: start + single.length };
}

export function parseMathRuns(label: string | undefined | null): MathRun[] {
  const input = normalizeMathLabel(label);
  const runs: MathRun[] = [];

  const push = (text: string, script: MathScript) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && last.script === script) {
      last.text += text;
      return;
    }
    runs.push({ text, script });
  };

  let base = '';
  const flushBase = () => {
    if (base) {
      push(base, 'base');
      base = '';
    }
  };

  let index = 0;
  while (index < input.length) {
    const char = input[index];

    if (char === '\\') {
      const command = /^[a-zA-Z]+/.exec(input.slice(index + 1));
      if (command) {
        const name = command[0];
        base += SYMBOLS[name] ?? name;
        index += 1 + name.length;
        continue;
      }

      const escaped = input[index + 1];
      if (escaped === ',' || escaped === ';' || escaped === ':') {
        base += ' ';
      } else if (escaped === '\\') {
        base += '';
      } else if (escaped) {
        base += escaped;
      }
      index += 2;
      continue;
    }

    if (char === '^' || char === '_') {
      flushBase();
      const group = readGroup(input, index + 1);
      push(group.text, char === '^' ? 'sup' : 'sub');
      index = group.next;
      continue;
    }

    // 普通分组花括号不显示，`\sqrt{x}` 才会读成 √x
    if (char === '{' || char === '}') {
      index += 1;
      continue;
    }

    if (char === '~') {
      base += ' ';
      index += 1;
      continue;
    }

    base += char;
    index += 1;
  }

  flushBase();

  return runs;
}

/** 有上下标时，盒子要额外留出一点顶部/底部余量 */
export function mathRunsHaveScript(runs: MathRun[]): boolean {
  return runs.some((run) => run.script !== 'base');
}
