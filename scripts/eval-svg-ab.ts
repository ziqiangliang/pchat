/**
 * A/B 对照实验：DSL + LayoutSolver（现状） vs 直接生成自包含 SVG（减法）
 *
 * 目的：验证自研布局求解与 DSL 中间层到底是资产还是包袱。
 * 两臂使用同一模型、同一组题目、同一 max_tokens，只改「输出什么」。
 *
 * 用法：
 *   npx tsx scripts/eval-svg-ab.ts                 # 全量 13 题
 *   npx tsx scripts/eval-svg-ab.ts --quick         # 5 题子集
 *   npx tsx scripts/eval-svg-ab.ts tcp             # 单题
 *   npx tsx scripts/eval-svg-ab.ts --concurrency 4 # 并发数（默认 4）
 */
import { readFileSync } from 'fs';
import { buildDSLSystemPrompt } from '../src/config/prompts';
import { DEFAULT_PROMPT_TUNE_PARAMS } from '../src/config/promptTune';
import { BENCHMARK_CASES, QUICK_BENCHMARK_IDS } from '../evaluator/benchmarkCases';
import { evaluateDSL } from '../src/evaluator';
import {
  buildPromptVersion,
  createRunOutputDir,
  saveRawDSL,
  saveRunReport,
} from '../src/evaluator/reportWriter';

for (const line of readFileSync('.env', 'utf8').split('\n')) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) process.env[m[1].trim()] = m[2].trim();
}

const MAX_TOKENS = 8192;

const SVG_SYSTEM_PROMPT = `你是一个"可视化讲解渲染器"。把用户的问题转换成一个完整的、可直接在浏览器打开的单文件 SVG（viewBox="0 0 800 500"），用图形和文字把概念讲清楚。

硬性要求：
1. 只输出 SVG 源码，从 <svg 开始、到 </svg> 结束；不要 markdown 代码块，不要任何解释
2. 根元素必须写 viewBox="0 0 800 500"；禁止 <image>、外链字体、@import、任何 http(s) 外链
3. 用 <defs><style> 里的 CSS 动画（animation-delay 依次递增）或 SMIL <animate> 实现"分步出现"：图形按讲解顺序逐步显现
4. 每一步配一句中文说明（<text>），总共不超过 6 步
5. 所有文字必须完整可见：不许互相重叠，不许超出画布边界
6. 标签用中文（专业术语保留英文），字号不小于 12px
7. 参考画布 800x500 自行安排坐标，保证版面干净有留白`;

/** 每题的关键概念，用于衡量内容覆盖（两臂同一标准） */
const CONCEPT_KEYWORDS: Record<string, string[]> = {
  tcp: ['SYN', 'ACK', '客户端', '服务端'],
  'bubble-sort': ['比较', '交换'],
  pythagoras: ['直角', '斜边'],
  photosynthesis: ['光', '二氧化碳', '叶绿'],
  'binary-search': ['中间', '区间'],
  'react-state': ['state', '渲染'],
  'newton-2': ['加速度', '质量'],
  'linked-list': ['节点', '指针'],
  http: ['请求', '响应'],
  'euler-path': ['欧拉', '度数'],
  blockchain: ['哈希', '区块'],
  transformer: ['线圈', '磁'],
  recursion: ['递归', '终止'],
};

interface LLMResult {
  content: string;
  tokens: number | null;
  ms: number;
}

async function callLLM(systemPrompt: string, question: string): Promise<LLMResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 240_000);

  try {
    const res = await fetch(`${process.env.VITE_LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.VITE_LLM_API_KEY}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: process.env.VITE_LLM_MODEL,
        stream: false,
        thinking: { type: 'disabled' },
        max_tokens: MAX_TOKENS,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: question },
        ],
      }),
    });
    if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);
    const data = await res.json();
    return {
      content: data.choices?.[0]?.message?.content ?? '',
      tokens: data.usage?.completion_tokens ?? null,
      ms: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
}

function stripFence(text: string): string {
  const fenced = text.match(/```(?:svg|xml|html)?\s*([\s\S]*?)```/i);
  return (fenced ? fenced[1] : text).trim();
}

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length;
}

/** 不依赖浏览器，仅从源码结构判断 SVG 是否可用 */
function analyzeSvg(raw: string) {
  const svg = stripFence(raw);
  const hasSvgRoot = /<svg[\s>]/i.test(svg) && /<\/svg>/i.test(svg);
  const textNodes = svg.match(/<text[\s\S]*?<\/text>/gi) ?? [];
  const textContent = textNodes
    .map((t) => t.replace(/<[^>]+>/g, ''))
    .join(' ')
    .replace(/\s+/g, ' ');

  return {
    parseOk: hasSvgRoot,
    fenced: /```/.test(raw),
    hasViewBox: /viewBox\s*=\s*["'][^"']*0 0 800 500/.test(svg),
    externalRefs: countMatches(svg, /(<image\b|xlink:href\s*=\s*["']http|@import|url\(\s*["']?http)/gi),
    elements:
      countMatches(svg, /<(rect|circle|ellipse|path|line|polygon|polyline)\b/gi),
    textCount: textNodes.length,
    textChars: textContent.length,
    idCount: countMatches(svg, /\bid\s*=\s*"/g),
    smilAnims: countMatches(svg, /<(animate|animateTransform|animateMotion|set)\b/gi),
    keyframes: countMatches(svg, /@keyframes/gi),
    stepLabels: countMatches(svg, /第\s*[一二三四五六七八九十\d]+\s*步/g),
    charCount: svg.length,
    svg,
    textContent,
  };
}

function conceptHits(text: string, id: string): { hit: number; total: number; missing: string[] } {
  const keys = CONCEPT_KEYWORDS[id] ?? [];
  const missing = keys.filter((k) => !text.toLowerCase().includes(k.toLowerCase()));
  return { hit: keys.length - missing.length, total: keys.length, missing };
}

function getFlagValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function selectCases(): typeof BENCHMARK_CASES {
  const flagValues = new Set([getFlagValue('--concurrency')].filter(Boolean) as string[]);
  const filterId = process.argv.slice(2).find((a) => !a.startsWith('--') && !flagValues.has(a));
  if (filterId) {
    const hit = BENCHMARK_CASES.filter((c) => c.id === filterId);
    if (hit.length === 0) throw new Error(`Unknown case id: ${filterId}`);
    return hit;
  }
  if (process.argv.includes('--quick')) {
    return BENCHMARK_CASES.filter((c) => QUICK_BENCHMARK_IDS.includes(c.id));
  }
  return BENCHMARK_CASES;
}

function concurrency(): number {
  const value = Number(getFlagValue('--concurrency') ?? 4);
  return Number.isFinite(value) && value > 0 ? value : 4;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

function avg(values: Array<number | null>): number {
  const valid = values.filter((v): v is number => typeof v === 'number');
  return valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length) : 0;
}

async function main() {
  const cases = selectCases();
  const limit = concurrency();
  const dslPrompt = buildDSLSystemPrompt(DEFAULT_PROMPT_TUNE_PARAMS);
  const promptVersion = buildPromptVersion(DEFAULT_PROMPT_TUNE_PARAMS, {
    fillVertexLabelFromId: true,
    injectDataLayoutForAlgorithm: true,
  });
  const outputDir = createRunOutputDir('ab', promptVersion.version);

  console.log(`Model: ${process.env.VITE_LLM_MODEL} | max_tokens: ${MAX_TOKENS}`);
  console.log(`Cases: ${cases.length} | concurrency: ${limit}`);
  console.log(`Output: ${outputDir}\n`);

  const results = await mapPool(cases, limit, async (testCase) => {
    const base = { id: testCase.id, domain: testCase.domain, open: testCase.open ?? false, question: testCase.question };
    try {
      const [dslCall, svgCall] = await Promise.all([
        callLLM(dslPrompt, testCase.question),
        callLLM(SVG_SYSTEM_PROMPT, testCase.question),
      ]);

      saveRawDSL(outputDir, `${testCase.id}.dsl`, dslCall.content);
      saveRawDSL(outputDir, `${testCase.id}.svg`, stripFence(svgCall.content));

      const dslEval = evaluateDSL(dslCall.content);
      const svgStats = analyzeSvg(svgCall.content);
      const dslConcepts = conceptHits(dslCall.content, testCase.id);
      const svgConcepts = conceptHits(`${svgStats.textContent} ${svgStats.svg}`, testCase.id);

      const row = {
        ...base,
        dsl: {
          score: dslEval.overallScore,
          parseable: dslEval.parseable,
          steps: dslEval.dsl?.steps.length ?? 0,
          nodes: new Set(dslEval.dsl?.steps.flatMap((s) => (s.add ?? []).map((n) => n.id)) ?? []).size,
          tokens: dslCall.tokens,
          ms: dslCall.ms,
          chars: dslCall.content.length,
          conceptHit: dslConcepts.hit,
          conceptTotal: dslConcepts.total,
          conceptMissing: dslConcepts.missing,
        },
        svg: {
          parseOk: svgStats.parseOk,
          hasViewBox: svgStats.hasViewBox,
          externalRefs: svgStats.externalRefs,
          elements: svgStats.elements,
          textCount: svgStats.textCount,
          textChars: svgStats.textChars,
          idCount: svgStats.idCount,
          anims: svgStats.smilAnims + svgStats.keyframes,
          stepLabels: svgStats.stepLabels,
          tokens: svgCall.tokens,
          ms: svgCall.ms,
          chars: svgStats.charCount,
          conceptHit: svgConcepts.hit,
          conceptTotal: svgConcepts.total,
          conceptMissing: svgConcepts.missing,
        },
      };

      console.log(
        `[${testCase.id}] DSL ${row.dsl.score}分 ${row.dsl.tokens ?? '?'}tok ${row.dsl.ms}ms ` +
        `| SVG ${row.svg.parseOk ? 'ok' : 'BAD'} 元素${row.svg.elements} 文字${row.svg.textCount} ` +
        `动画${row.svg.anims} ${row.svg.tokens ?? '?'}tok ${row.svg.ms}ms ` +
        `| 概念 ${row.dsl.conceptHit}/${row.dsl.conceptTotal} vs ${row.svg.conceptHit}/${row.svg.conceptTotal}`
      );
      return row;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`[${testCase.id}] FAILED: ${message}`);
      return { ...base, error: message };
    }
  });

  const ok = results.filter((r): r is Extract<typeof r, { dsl: unknown }> => 'dsl' in r);

  const aggregate = {
    caseCount: results.length,
    failed: results.length - ok.length,
    dsl: {
      avgScore: avg(ok.map((r) => r.dsl.score)),
      avgTokens: avg(ok.map((r) => r.dsl.tokens)),
      avgMs: avg(ok.map((r) => r.dsl.ms)),
      parseRate: ok.length ? Number((ok.filter((r) => r.dsl.parseable).length / ok.length).toFixed(2)) : 0,
      conceptCoverage: ok.length
        ? Number((ok.reduce((s, r) => s + r.dsl.conceptHit / r.dsl.conceptTotal, 0) / ok.length).toFixed(2))
        : 0,
    },
    svg: {
      parseRate: ok.length ? Number((ok.filter((r) => r.svg.parseOk).length / ok.length).toFixed(2)) : 0,
      viewBoxRate: ok.length ? Number((ok.filter((r) => r.svg.hasViewBox).length / ok.length).toFixed(2)) : 0,
      animRate: ok.length ? Number((ok.filter((r) => r.svg.anims > 0).length / ok.length).toFixed(2)) : 0,
      externalRefRate: ok.length
        ? Number((ok.filter((r) => r.svg.externalRefs > 0).length / ok.length).toFixed(2))
        : 0,
      avgTokens: avg(ok.map((r) => r.svg.tokens)),
      avgMs: avg(ok.map((r) => r.svg.ms)),
      avgElements: avg(ok.map((r) => r.svg.elements)),
      avgTextCount: avg(ok.map((r) => r.svg.textCount)),
      conceptCoverage: ok.length
        ? Number((ok.reduce((s, r) => s + r.svg.conceptHit / r.svg.conceptTotal, 0) / ok.length).toFixed(2))
        : 0,
    },
    tokenRatioSvgVsDsl: (() => {
      const d = avg(ok.map((r) => r.dsl.tokens));
      const s = avg(ok.map((r) => r.svg.tokens));
      return d ? Number((s / d).toFixed(2)) : 0;
    })(),
  };

  console.log('\n' + '='.repeat(78));
  console.log('AGGREGATE');
  console.log('='.repeat(78));
  console.log(`DSL 臂: ${aggregate.dsl.avgScore} 分 | ${aggregate.dsl.avgTokens} tok | ${aggregate.dsl.avgMs} ms | 概念覆盖 ${aggregate.dsl.conceptCoverage}`);
  console.log(`SVG 臂: 解析率 ${aggregate.svg.parseRate} | viewBox ${aggregate.svg.viewBoxRate} | 动画 ${aggregate.svg.animRate} | 外链 ${aggregate.svg.externalRefRate}`);
  console.log(`SVG 臂: ${aggregate.svg.avgElements} 图形元素 | ${aggregate.svg.avgTextCount} 段文字 | ${aggregate.svg.avgTokens} tok | ${aggregate.svg.avgMs} ms | 概念覆盖 ${aggregate.svg.conceptCoverage}`);
  console.log(`Token 比 (SVG/DSL): ${aggregate.tokenRatioSvgVsDsl}x`);

  const reportFile = saveRunReport(outputDir, {
    model: process.env.VITE_LLM_MODEL,
    timestamp: new Date().toISOString(),
    maxTokens: MAX_TOKENS,
    promptVersion,
    aggregate,
    cases: results,
  });
  console.log(`\nReport: ${reportFile}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
