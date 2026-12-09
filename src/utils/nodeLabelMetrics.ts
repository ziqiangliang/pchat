import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  NODE_PADDING,
  NODE_MIN_WIDTH,
  NODE_MAX_WIDTH,
  NODE_MIN_HEIGHT,
  NODE_MAX_HEIGHT,
  NODE_DEFAULT_HEIGHT,
  NODE_LINE_HEIGHT_RATIO,
  NODE_CHAR_WIDTH_CHINESE,
  NODE_CHAR_WIDTH_ENGLISH,
  DEFAULT_NODE_RADIUS,
  ANCHORED_POINT_RADIUS,
} from '../config/config';
import { Node, NODE_STYLES, NodeType, EdgeType, FigureNodeType, isFigureNodeType } from '../types';
import {
  parseMathRuns,
  mathRunsHaveScript,
  isMathNode,
  MATH_SCRIPT_SCALE,
  type MathRun
} from './mathText';

/** 与 GraphCanvas renderEdge 中边 label 样式一致 */
export const EDGE_LABEL_FONT_SIZE = 12;
export const EDGE_LABEL_Y_OFFSET = 10;

function isChineseChar(char: string): boolean {
  return /[\u4e00-\u9fa5]/.test(char);
}

function charWidth(char: string, fontSize: number): number {
  return isChineseChar(char)
    ? fontSize * NODE_CHAR_WIDTH_CHINESE
    : fontSize * NODE_CHAR_WIDTH_ENGLISH;
}

export function calculateTextWidth(label: string, fontSize: number): number {
  if (!label) return 0;

  let textWidth = 0;
  for (const char of label) {
    textWidth += charWidth(char, fontSize);
  }

  return textWidth;
}

// ==================== 数学公式度量 ====================

/** 公式太宽时整体缩字号，避免溢出画布；渲染与盒子必须用同一个结果 */
export function getMathFontSize(node: Node): number {
  const style = NODE_STYLES[node.type || 'concept'] || NODE_STYLES.concept;
  const base = style.fontSize;
  const natural = getMathRunsWidth(parseMathRuns(node.label), base);
  const maxTextWidth = NODE_MAX_WIDTH - NODE_PADDING * 2;

  if (natural <= maxTextWidth || natural <= 0) return base;
  return Math.max(10, (base * maxTextWidth) / natural);
}

/** 上下标按缩放后的字号计宽，和 tspan 的实际排版一致 */
export function getMathRunsWidth(runs: MathRun[], fontSize: number): number {
  return runs.reduce((sum, run) => {
    const runFontSize = run.script === 'base' ? fontSize : fontSize * MATH_SCRIPT_SCALE;
    return sum + calculateTextWidth(run.text, runFontSize);
  }, 0);
}

// ==================== 复合图元数据 ====================

function numberArray(data: Node['data']): number[] {
  if (!Array.isArray(data)) return [];
  return data.filter((item): item is number => typeof item === 'number');
}

export function getNumberLineRange(node: Node): [number, number] {
  const values = numberArray(node.data);
  if (values.length >= 2 && values[1] > values[0]) {
    return [values[0], values[1]];
  }
  return [-3, 5];
}

export function getAxesRanges(node: Node): {
  x: [number, number];
  y: [number, number];
} {
  const values = numberArray(node.data);
  const [x0, x1, y0, y1] = values;
  const valid = [x0, x1, y0, y1].every((value) => Number.isFinite(value));
  if (values.length >= 4 && valid && x1 > x0 && y1 > y0) {
    return { x: [x0, x1], y: [y0, y1] };
  }
  return { x: [-3, 4], y: [-2, 3] };
}

export function getBarValues(node: Node): number[] {
  const values = numberArray(node.data);
  return values.length > 0 ? values : [3, 5, 2, 6];
}

export function getMatrixRows(node: Node): Array<Array<number | string>> {
  const data = node.data;
  if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0])) {
    return data as Array<Array<number | string>>;
  }
  return [
    [1, 2],
    [3, 4]
  ];
}

/** 图元没声明 size 时的默认占位，渲染与评测共用 */
export function getFigureDefaultBox(node: Node): { width: number; height: number } {
  const type = node.type as FigureNodeType;

  switch (type) {
    case 'axes':
      return { width: 320, height: 220 };
    case 'numberLine':
      return { width: 320, height: 64 };
    case 'barChart':
      return { width: 300, height: 200 };
    case 'matrix': {
      const rows = getMatrixRows(node);
      const cols = Math.max(1, ...rows.map((row) => row.length));
      return { width: cols * 42 + 48, height: rows.length * 28 + 28 };
    }
    case 'brace':
      return { width: 200, height: 44 };
    case 'square':
      // 正方形由坐标系里的两个角点决定，这里的默认值只用于布局占位
      return { width: 120, height: 120 };
    case 'polygon':
      // 多边形由坐标系里的顶点决定，这里的默认值只用于布局占位
      return { width: 120, height: 120 };
    default:
      return { width: 200, height: 44 };
  }
}

/**
 * 按实际字符宽度把 label 折成多行。
 * 渲染（GraphCanvas 的 tspan）与尺寸计算（getNodeBox）必须共用这一份折行结果，
 * 否则盒子按多行算高、文字却画成一行，长 label 会溢出压住别的元素。
 */
export function wrapLabel(
  label: string,
  fontSize: number,
  maxWidth: number = NODE_MAX_WIDTH - NODE_PADDING * 2
): string[] {
  const text = label ?? '';
  if (!text) return [];

  const lines: string[] = [];

  text.split('\n').forEach((segment) => {
    if (!segment) {
      lines.push('');
      return;
    }

    let current = '';
    let currentWidth = 0;

    for (const char of segment) {
      const width = charWidth(char, fontSize);
      if (current && currentWidth + width > maxWidth) {
        lines.push(current);
        current = char;
        currentWidth = width;
      } else {
        current += char;
        currentWidth += width;
      }
    }

    if (current) lines.push(current);
  });

  return lines;
}

export function calculateNodeWidth(label: string, fontSize: number): number {
  if (!label) return NODE_MIN_WIDTH;

  const textWidth = calculateTextWidth(label, fontSize);
  const width = textWidth + NODE_PADDING * 2;

  return Math.max(NODE_MIN_WIDTH, Math.min(width, NODE_MAX_WIDTH));
}

export function calculateNodeHeight(label: string, fontSize: number): number {
  const lines = wrapLabel(label, fontSize).length;
  if (lines === 0) return NODE_DEFAULT_HEIGHT;

  const lineHeight = fontSize * NODE_LINE_HEIGHT_RATIO;
  const height = lines * lineHeight + NODE_PADDING * 2;

  return Math.max(NODE_MIN_HEIGHT, Math.min(height, NODE_MAX_HEIGHT));
}

export interface LabelBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * 节点实际占用的尺寸：模型声明的 size 只是下限，装不下文字就会被撑大。
 * 渲染（GraphCanvas）与布局修正（LayoutOptimizer）必须共用这一个口径。
 */
export function getNodeBox(node: Node): { width: number; height: number } {
  const nodeType: NodeType = node.type || 'concept';
  const style = NODE_STYLES[nodeType] || NODE_STYLES.concept;
  const label = node.label || '';

  const declaredWidth = node.size?.width ?? (node.size?.radius ? node.size.radius * 2 : 0);
  const declaredHeight = node.size?.height ?? (node.size?.radius ? node.size.radius * 2 : 0);

  // 图元自己决定占位，label 只是图上的标题，不参与撑盒
  if (isFigureNodeType(nodeType)) {
    const fallback = getFigureDefaultBox(node);
    return {
      width: Math.max(declaredWidth, fallback.width),
      height: Math.max(declaredHeight, fallback.height),
    };
  }

  // 公式按 run 排版度量，超出最大宽度时整体缩字号（与 getMathFontSize 同口径）
  if (isMathNode(node)) {
    const fontSize = getMathFontSize(node);
    const runs = parseMathRuns(label);
    const textWidth = getMathRunsWidth(runs, fontSize);
    const textHeight =
      fontSize * NODE_LINE_HEIGHT_RATIO + (mathRunsHaveScript(runs) ? fontSize * 0.3 : 0);

    return {
      width: Math.max(declaredWidth, textWidth + NODE_PADDING * 2, NODE_MIN_WIDTH),
      height: Math.max(declaredHeight, textHeight + NODE_PADDING * 2, NODE_MIN_HEIGHT),
    };
  }

  // 挂在坐标系上的圆形节点是"点 + 旁侧标签"（Manim 的 Dot + next_to）：
  // 盒子只算点本身，label 画在点旁边，不参与撑盒——否则 "O(0,0)" 这类
  // 文字会把点撑成大圆，盖住整个网格。
  if (node.coord?.on && style.shape === 'circle') {
    const r = node.size?.radius ?? ANCHORED_POINT_RADIUS;
    return {
      width: Math.max(declaredWidth, r * 2),
      height: Math.max(declaredHeight, r * 2),
    };
  }

  const labelWidth = calculateNodeWidth(label, style.fontSize);
  const labelHeight = calculateNodeHeight(label, style.fontSize);
  const minSide = style.shape === 'circle' ? DEFAULT_NODE_RADIUS * 2 : 0;

  return {
    width: Math.max(declaredWidth, labelWidth, minSide),
    height: Math.max(declaredHeight, labelHeight, minSide),
  };
}

export function getNodeLabelBounds(node: Node, position?: { x: number; y: number }): LabelBounds {
  const pos = position ?? {
    x: node.x ?? node.pos?.x ?? 0,
    y: node.y ?? node.pos?.y ?? 0,
  };

  const nodeType: NodeType = node.type || 'concept';
  const style = NODE_STYLES[nodeType] || NODE_STYLES.concept;

  // 挂在坐标系上的点：文字画在点的右侧（与渲染的旁侧标签同口径），
  // label bounds 不再以点为中心
  if (node.coord?.on && style.shape === 'circle') {
    const r = node.size?.radius ?? ANCHORED_POINT_RADIUS;
    if (!node.label) {
      return {
        left: pos.x - r, right: pos.x + r,
        top: pos.y - r, bottom: pos.y + r,
        width: r * 2, height: r * 2,
      };
    }
    const labelWidth = calculateNodeWidth(node.label, style.fontSize);
    const labelHeight = calculateNodeHeight(node.label, style.fontSize);
    const left = pos.x + r + 4;
    return {
      left,
      right: left + labelWidth,
      top: pos.y - labelHeight / 2,
      bottom: pos.y + labelHeight / 2,
      width: labelWidth,
      height: labelHeight,
    };
  }

  const { width, height } = getNodeBox(node);
  // 普通节点的文字块中心比几何中心低一点；图元按盒子正中算
  const textCenterY = isFigureNodeType(nodeType) ? pos.y : pos.y + style.fontSize / 3;

  return {
    left: pos.x - width / 2,
    right: pos.x + width / 2,
    top: textCenterY - height / 2,
    bottom: textCenterY + height / 2,
    width,
    height,
  };
}

export function labelBoundsOverlap(
  a: LabelBounds,
  b: LabelBounds,
  padding = 4
): boolean {
  return !(
    a.right + padding <= b.left ||
    b.right + padding <= a.left ||
    a.bottom + padding <= b.top ||
    b.bottom + padding <= a.top
  );
}

export function nodeLabelsOverlap(a: Node, b: Node, padding = 4): boolean {
  const boundsA = getNodeLabelBounds(a);
  const boundsB = getNodeLabelBounds(b);
  return labelBoundsOverlap(boundsA, boundsB, padding);
}

export function overlapArea(a: LabelBounds, b: LabelBounds): number {
  const overlapWidth = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapHeight = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (overlapWidth <= 0 || overlapHeight <= 0) return 0;
  return overlapWidth * overlapHeight;
}

export function getEdgeLabelBounds(
  label: string,
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number },
  fontSize = EDGE_LABEL_FONT_SIZE,
  yOffset = EDGE_LABEL_Y_OFFSET
): LabelBounds | null {
  const trimmed = label?.trim();
  if (!trimmed) return null;

  return edgeLabelBoundsAt(
    trimmed,
    (fromPos.x + toPos.x) / 2,
    (fromPos.y + toPos.y) / 2,
    fontSize,
    yOffset
  );
}

function edgeLabelBoundsAt(
  label: string,
  cx: number,
  cy: number,
  fontSize: number,
  yOffset: number
): LabelBounds {
  const baselineY = cy - yOffset;
  const width = calculateTextWidth(label, fontSize);
  const height = fontSize * NODE_LINE_HEIGHT_RATIO;

  return {
    left: cx - width / 2,
    right: cx + width / 2,
    top: baselineY - height * 0.85,
    bottom: baselineY + height * 0.15,
    width,
    height,
  };
}

export interface EdgeLabelPlacement {
  /** 文字锚点（text-anchor=middle 的 x，基线上移 yOffset 前的 y） */
  x: number;
  y: number;
  bounds: LabelBounds;
}

/** 曲线的控制点：渲染与标签摆位必须用同一份几何，否则标签会飘在线外 */
export function getCurveControlPoint(
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number }
): { x: number; y: number } {
  const midX = (fromPos.x + toPos.x) / 2;
  const midY = (fromPos.y + toPos.y) / 2;
  return {
    x: midX + (toPos.y - fromPos.y) * 0.2,
    y: midY - (toPos.x - fromPos.x) * 0.2,
  };
}

/** 边上的参数点：曲线按二次贝塞尔采样，其余按直线采样 */
export function pointOnEdge(
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number },
  t: number,
  edgeType?: EdgeType
): { x: number; y: number } {
  if (edgeType === 'curve') {
    const ctrl = getCurveControlPoint(fromPos, toPos);
    const mt = 1 - t;
    return {
      x: mt * mt * fromPos.x + 2 * mt * t * ctrl.x + t * t * toPos.x,
      y: mt * mt * fromPos.y + 2 * mt * t * ctrl.y + t * t * toPos.y,
    };
  }

  return {
    x: fromPos.x + (toPos.x - fromPos.x) * t,
    y: fromPos.y + (toPos.y - fromPos.y) * t,
  };
}

/** 从中点开始向两端扩散的候选位置，同样干净时优先靠近中点 */
const EDGE_LABEL_CANDIDATE_T = [0.5, 0.38, 0.62, 0.26, 0.74];

/** 与评测判定保持一致的 4px 容差 */
const EDGE_LABEL_SAFETY_PADDING = 4;

/**
 * 标签沿法线避让的最大位移。
 * 无上限时障碍一多，标签会被推到几百像素外，"以 a 为边"就跑到画面另一头去了；
 * 宁可和障碍轻微重叠，也不能让文字和它描述的边失联。
 */
const EDGE_LABEL_MAX_ESCAPE = 60;

/**
 * 边 label 的摆位：默认画在中点，被节点文字压住时沿边滑到最近的空位。
 * 渲染与评测必须共用这个函数，否则分数会和画面不一致。
 */
export function placeEdgeLabel(
  label: string,
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number },
  obstacles: LabelBounds[] = [],
  fontSize = EDGE_LABEL_FONT_SIZE,
  yOffset = EDGE_LABEL_Y_OFFSET,
  edgeType?: EdgeType
): EdgeLabelPlacement | null {
  const trimmed = label?.trim();
  if (!trimmed) return null;

  const inflated = obstacles.map((box) => ({
    ...box,
    left: box.left - EDGE_LABEL_SAFETY_PADDING,
    right: box.right + EDGE_LABEL_SAFETY_PADDING,
    top: box.top - EDGE_LABEL_SAFETY_PADDING,
    bottom: box.bottom + EDGE_LABEL_SAFETY_PADDING,
  }));

  const placements: EdgeLabelPlacement[] = [];
  let bestIndex = 0;
  let bestScore = Infinity;

  EDGE_LABEL_CANDIDATE_T.forEach((t, index) => {
    const point = pointOnEdge(fromPos, toPos, t, edgeType);
    const bounds = edgeLabelBoundsAt(trimmed, point.x, point.y, fontSize, yOffset);
    placements.push({ x: point.x, y: point.y, bounds });

    let overlap = 0;
    for (const box of inflated) {
      overlap += overlapArea(bounds, box);
    }

    const outOfCanvas = isOutOfCanvas(bounds);

    // 重叠面积为主，越出画布重罚，其余按候选顺序（越靠近中点越优先）打破平局
    const score = overlap + (outOfCanvas ? 1e6 : 0) + index;

    if (score < bestScore) {
      bestScore = score;
      bestIndex = placements.length - 1;
    }
  });

  let best = placements[bestIndex];

  // 边太短、标签塞不进两个端点之间时，沿边的法线方向挪出障碍
  if (totalOverlap(best.bounds, inflated) > 0) {
    const len = Math.hypot(toPos.x - fromPos.x, toPos.y - fromPos.y) || 1;
    const nx = -(toPos.y - fromPos.y) / len;
    const ny = (toPos.x - fromPos.x) / len;

    const candidates = [
      escapeFromObstacles(best.bounds, inflated, nx, ny),
      escapeFromObstacles(best.bounds, inflated, -nx, -ny),
    ]
      .filter((box) => !isOutOfCanvas(box))
      .filter((box) => boundsCenterDistance(box, best.bounds) <= EDGE_LABEL_MAX_ESCAPE)
      .sort((a, b) => totalOverlap(a, inflated) - totalOverlap(b, inflated));

    if (candidates.length > 0 && totalOverlap(candidates[0], inflated) < totalOverlap(best.bounds, inflated)) {
      const escaped = candidates[0];
      best = {
        x: (escaped.left + escaped.right) / 2,
        y: escaped.top + escaped.height * 0.85 + yOffset,
        bounds: escaped,
      };
    }
  }

  return best;
}

function totalOverlap(bounds: LabelBounds, obstacles: LabelBounds[]): number {
  let sum = 0;
  for (const box of obstacles) sum += overlapArea(bounds, box);
  return sum;
}

function boundsCenterDistance(a: LabelBounds, b: LabelBounds): number {
  return Math.hypot(
    (a.left + a.right) / 2 - (b.left + b.right) / 2,
    (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2
  );
}

function isOutOfCanvas(bounds: LabelBounds): boolean {
  return (
    bounds.left < 0 ||
    bounds.right > CANVAS_WIDTH ||
    bounds.top < 0 ||
    bounds.bottom > CANVAS_HEIGHT
  );
}

function shiftBounds(bounds: LabelBounds, dx: number, dy: number): LabelBounds {
  return {
    ...bounds,
    left: bounds.left + dx,
    right: bounds.right + dx,
    top: bounds.top + dy,
    bottom: bounds.bottom + dy,
  };
}

/** 沿 (nx, ny) 方向把标签挪出所有障碍，最多迭代 4 轮避免来回震荡 */
function escapeFromObstacles(
  bounds: LabelBounds,
  obstacles: LabelBounds[],
  nx: number,
  ny: number
): LabelBounds {
  let box = bounds;

  for (let round = 0; round < 4; round++) {
    let moved = false;

    for (const obstacle of obstacles) {
      if (overlapArea(box, obstacle) <= 0) continue;

      if (Math.abs(nx) >= Math.abs(ny)) {
        const shift = nx >= 0
          ? obstacle.right - box.left + EDGE_LABEL_SAFETY_PADDING
          : obstacle.left - box.right - EDGE_LABEL_SAFETY_PADDING;
        box = shiftBounds(box, shift, 0);
      } else {
        const shift = ny >= 0
          ? obstacle.bottom - box.top + EDGE_LABEL_SAFETY_PADDING
          : obstacle.top - box.bottom - EDGE_LABEL_SAFETY_PADDING;
        box = shiftBounds(box, 0, shift);
      }

      moved = true;
    }

    if (!moved) break;
  }

  return box;
}
