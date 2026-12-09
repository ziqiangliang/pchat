import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT
} from '../config/config';
import {
  getNodeBox,
  getNodeLabelBounds,
  placeEdgeLabel,
  pointOnEdge,
  labelBoundsOverlap,
  nodeLabelsOverlap,
  overlapArea,
  type LabelBounds,
} from '../utils/nodeLabelMetrics';
import { safeParseDSL } from '../utils/jsonParser';
import {
  toFigureFrame,
  mapFigurePoint,
  mapFigureRect,
  mapFigurePolygon,
  polygonCentroid
} from '../utils/figureGeometry';
import { layoutOptimizer, buildNodeVisibility } from '../engines/layoutOptimizer';
import {
  DSL,
  Edge,
  EdgeType,
  LayoutType,
  Node,
  NodeType,
  Position,
  Step,
  RATE_FUNCS,
  RateFunc,
  isFigureNodeType
} from '../types';
import {
  CATEGORY_WEIGHTS,
  CategoryScore,
  DSLEvalResult,
  EvalCategory,
  EvalGrade,
  EvalIssue,
  IssueSeverity
} from './types';

const VALID_NODE_TYPES: NodeType[] = [
  'vertex', 'concept', 'dataPoint', 'annotation', 'image', 'process', 'event',
  'math', 'axes', 'numberLine', 'barChart', 'matrix', 'brace', 'square', 'polygon'
];
const VALID_EDGE_TYPES: EdgeType[] = ['straight', 'curve', 'arrow', 'diagonal'];
const VALID_LAYOUT_TYPES: LayoutType[] = ['geometry', 'flow', 'network', 'data'];

const SEVERITY_PENALTY: Record<IssueSeverity, number> = {
  error: 20,
  warning: 8,
  info: 2
};

/** 两个节点盒子的可见间隙小于该值时提示「过近」 */
const MIN_VISUAL_GAP = 8;
/** 边标签中心离所属边超过该距离，说明被避让逻辑甩到了不相干的位置 */
const MAX_EDGE_LABEL_DISTANCE = 80;

function issue(
  severity: IssueSeverity,
  category: EvalCategory,
  code: string,
  message: string,
  extra?: Pick<EvalIssue, 'stepIndex' | 'path'>
): EvalIssue {
  return { severity, category, code, message, ...extra };
}

function scoreCategory(category: EvalCategory, issues: EvalIssue[]): CategoryScore {
  const categoryIssues = issues.filter((item) => item.category === category);
  const penalty = categoryIssues.reduce(
    (sum, item) => sum + SEVERITY_PENALTY[item.severity],
    0
  );

  return {
    score: Math.max(0, 100 - penalty),
    weight: CATEGORY_WEIGHTS[category],
    issues: categoryIssues
  };
}

function toGrade(score: number): EvalGrade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function buildSummary(result: Omit<DSLEvalResult, 'summary'>): string {
  if (!result.parseable) {
    return 'DSL 无法解析，请先修复 JSON 格式问题。';
  }

  const errors = result.issues.filter((item) => item.severity === 'error').length;
  const warnings = result.issues.filter((item) => item.severity === 'warning').length;

  if (errors === 0 && warnings === 0) {
    return `DSL 质量良好，综合得分 ${result.overallScore}（${result.grade}）。`;
  }

  const weakest = Object.values(result.categories)
    .sort((a, b) => a.score - b.score)[0];

  return `综合得分 ${result.overallScore}（${result.grade}），发现 ${errors} 个错误、${warnings} 个警告；最弱项为 ${weakest.issues[0]?.category ?? 'unknown'}（${weakest.score} 分）。`;
}

function getNodePosition(node: Node): { x: number; y: number } {
  return {
    x: node.x ?? node.pos?.x ?? CANVAS_WIDTH / 2,
    y: node.y ?? node.pos?.y ?? CANVAS_HEIGHT / 2
  };
}

function estimateNodeSize(node: Node): { width: number; height: number } {
  // 与渲染同一口径：文字撑开、图元默认占位都由 getNodeBox 决定
  return getNodeBox(node);
}

function boxesOverlap(a: Node, b: Node): boolean {
  const posA = getNodePosition(a);
  const posB = getNodePosition(b);
  const sizeA = estimateNodeSize(a);
  const sizeB = estimateNodeSize(b);

  const dx = Math.abs(posA.x - posB.x);
  const dy = Math.abs(posA.y - posB.y);
  const minDx = (sizeA.width + sizeB.width) / 2;
  const minDy = (sizeA.height + sizeB.height) / 2;

  return dx < minDx && dy < minDy;
}

function isOutOfBounds(node: Node): boolean {
  const { x, y } = getNodePosition(node);
  const { width, height } = estimateNodeSize(node);

  return (
    x - width / 2 < 0 ||
    x + width / 2 > CANVAS_WIDTH ||
    y - height / 2 < 0 ||
    y + height / 2 > CANVAS_HEIGHT
  );
}

function stepHasAction(step: Step): boolean {
  return Boolean(
    (step.add && step.add.length > 0) ||
    (step.connect && step.connect.length > 0) ||
    (step.remove && step.remove.length > 0) ||
    (step.highlight && step.highlight.length > 0) ||
    (step.transform && step.transform.length > 0) ||
    (step.timeline && step.timeline.length > 0)
  );
}

function isValidRate(rate?: string): boolean {
  return Boolean(rate) && RATE_FUNCS.includes(rate as RateFunc);
}

function checkPromptCompliance(rawText: string, issues: EvalIssue[]): void {
  if (rawText.includes('```')) {
    issues.push(issue('warning', 'prompt', 'MARKDOWN_FENCE', '输出包含 markdown 代码块标记，违反「只输出 JSON」规则'));
  }

  const trimmed = rawText.trim();
  if (trimmed && !trimmed.startsWith('{')) {
    issues.push(issue('warning', 'prompt', 'NON_JSON_PREFIX', 'JSON 前存在额外文本，可能影响流式解析'));
  }
}

function checkSchema(dsl: DSL, issues: EvalIssue[]): void {
  if (dsl.layoutHints?.type && !VALID_LAYOUT_TYPES.includes(dsl.layoutHints.type)) {
    issues.push(issue(
      'warning',
      'schema',
      'INVALID_LAYOUT_TYPE',
      `未知布局类型: ${dsl.layoutHints.type}`,
      { path: 'layoutHints.type' }
    ));
  }

  dsl.steps.forEach((step, stepIndex) => {
    step.add?.forEach((node, nodeIndex) => {
      const path = `steps[${stepIndex}].add[${nodeIndex}]`;
      const isFigure = isFigureNodeType(node.type);

      if (!node.id) {
        issues.push(issue('error', 'schema', 'MISSING_NODE_ID', '节点缺少 id', { stepIndex, path }));
      }

      // 图元本身已经表达了内容，label 只当图题，可以不写
      if ((!node.label || node.label.trim() === '') && !isFigure) {
        issues.push(issue('error', 'schema', 'MISSING_NODE_LABEL', '节点缺少 label', { stepIndex, path }));
      }

      if (node.type && !VALID_NODE_TYPES.includes(node.type)) {
        issues.push(issue('warning', 'schema', 'INVALID_NODE_TYPE', `未知节点类型: ${node.type}`, { stepIndex, path }));
      }

      if (node.type === 'barChart' && !Array.isArray(node.data)) {
        issues.push(issue('warning', 'schema', 'MISSING_FIGURE_DATA', 'barChart 需要 data 数组提供柱高', { stepIndex, path }));
      }

      if (node.type === 'matrix' && !(Array.isArray(node.data) && Array.isArray(node.data[0]))) {
        issues.push(issue('warning', 'schema', 'MISSING_FIGURE_DATA', 'matrix 需要二维 data 数组', { stepIndex, path }));
      }

      if (node.type === 'square' && !(Array.isArray(node.data) && node.coord)) {
        issues.push(issue('warning', 'schema', 'MISSING_FIGURE_DATA', 'square 需要用 coord 给一个角、data 给对角 [x2,y2]', { stepIndex, path }));
      }

      if (node.type === 'polygon' && !(node.coord?.on && Array.isArray(node.data) && node.data.length >= 3)) {
        issues.push(issue('warning', 'schema', 'MISSING_FIGURE_DATA', 'polygon 需要 coord.on 指向坐标系、data 给至少 3 个顶点 [[x,y],...]', { stepIndex, path }));
      }

      // 挂在图元坐标系上的节点由映射定位，本来就不该写 x/y
      if (!node.coord) {
        if (node.x === undefined && node.pos?.x === undefined) {
          issues.push(issue('warning', 'prompt', 'MISSING_NODE_X', '节点缺少 x 坐标', { stepIndex, path }));
        }

        if (node.y === undefined && node.pos?.y === undefined) {
          issues.push(issue('warning', 'prompt', 'MISSING_NODE_Y', '节点缺少 y 坐标', { stepIndex, path }));
        }
      }
    });

    step.connect?.forEach((edge, edgeIndex) => {
      const path = `steps[${stepIndex}].connect[${edgeIndex}]`;
      checkEdge(edge, stepIndex, path, issues);
    });

    if (step.animate?.rate && !isValidRate(step.animate.rate)) {
      issues.push(issue(
        'warning',
        'schema',
        'INVALID_RATE',
        `未知动画速率: ${step.animate.rate}（可用 ${RATE_FUNCS.join('/')}）`,
        { stepIndex, path: `steps[${stepIndex}].animate.rate` }
      ));
    }

    step.transform?.forEach((action, actionIndex) => {
      const path = `steps[${stepIndex}].transform[${actionIndex}]`;

      if (!action?.id) {
        issues.push(issue('error', 'schema', 'MISSING_TRANSFORM_ID', 'transform 缺少 id', { stepIndex, path }));
        return;
      }

      if (!action.to || typeof action.to !== 'object' || Object.keys(action.to).length === 0) {
        issues.push(issue(
          'warning',
          'schema',
          'EMPTY_TRANSFORM_TARGET',
          `transform "${action.id}" 的 to 为空，画面上不会有任何变化`,
          { stepIndex, path }
        ));
      }

      if (action.rate && !isValidRate(action.rate)) {
        issues.push(issue(
          'warning',
          'schema',
          'INVALID_RATE',
          `未知动画速率: ${action.rate}（可用 ${RATE_FUNCS.join('/')}）`,
          { stepIndex, path }
        ));
      }
    });
  });
}

function checkEdge(
  edge: Edge,
  stepIndex: number,
  path: string,
  issues: EvalIssue[]
): void {
  if (!edge.from || !edge.to) {
    issues.push(issue('error', 'schema', 'INVALID_EDGE', '边缺少 from 或 to', { stepIndex, path }));
  }

  if (edge.type && !VALID_EDGE_TYPES.includes(edge.type)) {
    issues.push(issue('warning', 'schema', 'INVALID_EDGE_TYPE', `未知边类型: ${edge.type}`, { stepIndex, path }));
  }
}

function checkVisibleLayout(
  visibleNodes: Node[],
  stepIndex: number,
  issues: EvalIssue[],
  anchoredTo: Map<string, string> = new Map()
): void {
  // 正方形是坐标系里的面积块，位置由两个角点决定，不按普通节点盒判重叠
  const layoutNodes = visibleNodes.filter((node) => node.type !== 'square' && node.type !== 'polygon');
  // 坐标系/数轴是"容器"：点就画在它里面，不能算作与它重叠
  const isContainerOf = (child: Node, parent: Node): boolean =>
    anchoredTo.get(child.id) === parent.id;

  layoutNodes.forEach((node) => {
    if (isOutOfBounds(node)) {
      issues.push(issue(
        'warning',
        'layout',
        'NODE_OUT_OF_BOUNDS',
        `节点 "${node.id}" 超出画布范围（${CANVAS_WIDTH}x${CANVAS_HEIGHT}）`,
        { stepIndex, path: `steps[${stepIndex}]` }
      ));
    }
  });

  for (let i = 0; i < layoutNodes.length; i++) {
    for (let j = i + 1; j < layoutNodes.length; j++) {
      const a = layoutNodes[i];
      const b = layoutNodes[j];

      // 挂在坐标系上的点与坐标系本身不算"互相压住"
      if (isContainerOf(a, b) || isContainerOf(b, a)) continue;

      if (boxesOverlap(a, b)) {
        issues.push(issue(
          'warning',
          'layout',
          'NODE_OVERLAP',
          `节点 "${a.id}" 与 "${b.id}" 可能重叠`,
          { stepIndex, path: `steps[${stepIndex}]` }
        ));
      }

      if (nodeLabelsOverlap(a, b)) {
        const areaA = getNodeLabelBounds(a);
        const areaB = getNodeLabelBounds(b);
        const overlap = Math.round(overlapArea(areaA, areaB));
        issues.push(issue(
          'warning',
          'layout',
          'LABEL_OVERLAP',
          `节点 "${a.id}" 与 "${b.id}" 的 label 可能相互覆盖（重叠约 ${overlap}px²）`,
          { stepIndex, path: `steps[${stepIndex}]` }
        ));
      }

      // 「过近」按盒子间隙判定：绝对中心距对 50~250px 宽窄差异很大的节点没有意义
      const posA = getNodePosition(a);
      const posB = getNodePosition(b);
      const boxA = getNodeBox(a);
      const boxB = getNodeBox(b);
      const gap = Math.max(
        Math.abs(posA.x - posB.x) - (boxA.width + boxB.width) / 2,
        Math.abs(posA.y - posB.y) - (boxA.height + boxB.height) / 2
      );
      if (gap >= 0 && gap < MIN_VISUAL_GAP) {
        issues.push(issue(
          'info',
          'layout',
          'NODE_TOO_CLOSE',
          `节点 "${a.id}" 与 "${b.id}" 间距过近（间隙约 ${Math.round(gap)}px）`,
          { stepIndex, path: `steps[${stepIndex}]` }
        ));
      }
    }
  }
}

/** 标签中心到边（曲线按贝塞尔采样）的最短距离 */
function labelDistanceToEdge(
  bounds: LabelBounds,
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number },
  edgeType?: EdgeType
): number {
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;

  let min = Infinity;
  const samples = 16;
  for (let i = 0; i <= samples; i++) {
    const point = pointOnEdge(fromPos, toPos, i / samples, edgeType);
    min = Math.min(min, Math.hypot(point.x - centerX, point.y - centerY));
  }
  return min;
}

/** 图元的数值范围：axes 两轴区间、numberLine 单区间、barChart 项数、matrix 行列数 */
function figureRange(node: Node): {
  x?: [number, number];
  y?: [number, number];
  value?: [number, number];
  count?: number;
  rows?: number;
  cols?: number;
} {
  const data = Array.isArray(node.data) ? node.data : [];
  const nums = data.map((item) => Number(item));

  if (node.type === 'axes') {
    return {
      x: [Number.isFinite(nums[0]) ? nums[0] : 0, Number.isFinite(nums[1]) ? nums[1] : 10],
      y: [Number.isFinite(nums[2]) ? nums[2] : 0, Number.isFinite(nums[3]) ? nums[3] : 10],
    };
  }
  if (node.type === 'numberLine') {
    return {
      value: [Number.isFinite(nums[0]) ? nums[0] : 0, Number.isFinite(nums[1]) ? nums[1] : 10],
    };
  }
  if (node.type === 'barChart') {
    return { count: nums.length };
  }
  if (node.type === 'matrix') {
    const firstRow = Array.isArray(data[0]) ? (data[0] as unknown[]) : [];
    return { rows: data.length, cols: firstRow.length };
  }
  return {};
}

interface VisibleEdge {
  from: string;
  to: string;
  label: string;
  key: string;
  type?: EdgeType;
}

function checkVisibleEdgeLabels(
  visibleNodes: Node[],
  visibleEdges: VisibleEdge[],
  nodeRegistry: Map<string, Node>,
  stepIndex: number,
  issues: EvalIssue[],
  reportedEdgePairs: Set<string>,
  reportedEdgeNodePairs: Set<string>,
  reportedFarLabels: Set<string>,
  anchoredTo: Map<string, string> = new Map()
): void {
  // 后摆的标签把先摆的当作障碍，避免同一区域的多条边 label 互相压住。
  // 坐标系/数轴只是网格与刻度，文字压在上面是正常的，不参与避让。
  const obstacles = visibleNodes
    .filter((node) => node.type !== 'axes' && node.type !== 'numberLine')
    .map((node) => getNodeLabelBounds(node));

  const labeledEdges = visibleEdges
    .map((edge) => {
      const fromNode = nodeRegistry.get(edge.from);
      const toNode = nodeRegistry.get(edge.to);
      if (!fromNode || !toNode) return null;

      const fromPos = getNodePosition(fromNode);
      const toPos = getNodePosition(toNode);
      const placement = placeEdgeLabel(
        edge.label,
        fromPos,
        toPos,
        obstacles,
        undefined,
        undefined,
        edge.type
      );
      if (!placement) return null;

      obstacles.push(placement.bounds);
      return { edge, bounds: placement.bounds, fromPos, toPos };
    })
    .filter((item): item is { edge: VisibleEdge; bounds: LabelBounds; fromPos: { x: number; y: number }; toPos: { x: number; y: number } } => Boolean(item));

  // 标签被甩飞：避让过硬时宁可挪远，也要在评测里暴露出来，否则画面上"文字和它描述的线"失联
  labeledEdges.forEach(({ edge, bounds, fromPos, toPos }) => {
    const edgeLength = Math.hypot(toPos.x - fromPos.x, toPos.y - fromPos.y);
    if (edgeLength < 80) return;

    const distance = labelDistanceToEdge(bounds, fromPos, toPos, edge.type);
    if (distance <= MAX_EDGE_LABEL_DISTANCE) return;

    const pairKey = `${edge.from}->${edge.to}:${edge.label}`;
    if (reportedFarLabels.has(pairKey)) return;
    reportedFarLabels.add(pairKey);

    issues.push(issue(
      'warning',
      'layout',
      'EDGE_LABEL_FAR',
      `连线 "${edge.from}→${edge.to}" 的 label "${edge.label}" 离该边约 ${Math.round(distance)}px，读者难以对应`,
      { stepIndex, path: `steps[${stepIndex}]` }
    ));
  });

  for (let i = 0; i < labeledEdges.length; i++) {
    for (let j = i + 1; j < labeledEdges.length; j++) {
      const a = labeledEdges[i];
      const b = labeledEdges[j];
      if (!labelBoundsOverlap(a.bounds, b.bounds)) continue;

      const overlap = Math.round(overlapArea(a.bounds, b.bounds));
      const pairKey = [a.edge.key, b.edge.key].sort().join('|');
      if (reportedEdgePairs.has(pairKey)) continue;
      reportedEdgePairs.add(pairKey);

      issues.push(issue(
        'warning',
        'layout',
        'EDGE_LABEL_OVERLAP',
        `连线 "${a.edge.from}→${a.edge.to}" 与 "${b.edge.from}→${b.edge.to}" 的 label 可能相互覆盖（重叠约 ${overlap}px²）`,
        { stepIndex, path: `steps[${stepIndex}]` }
      ));
    }
  }

  labeledEdges.forEach(({ edge, bounds }) => {
    visibleNodes.forEach((node) => {
      // 坐标系/数轴只是背景网格，边标签画在里面是正常的；
      // 边端点挂着的图元是"容器"，与它的标签不算互相压住
      if (node.type === 'axes' || node.type === 'numberLine') return;
      if (anchoredTo.get(edge.from) === node.id || anchoredTo.get(edge.to) === node.id) return;

      const nodeBox = getNodeLabelBounds(node);
      if (!labelBoundsOverlap(bounds, nodeBox)) return;

      const overlap = Math.round(overlapArea(bounds, nodeBox));
      const pairKey = `${edge.key}|${node.id}`;
      if (reportedEdgeNodePairs.has(pairKey)) return;
      reportedEdgeNodePairs.add(pairKey);

      issues.push(issue(
        'warning',
        'layout',
        'EDGE_NODE_LABEL_OVERLAP',
        `连线 "${edge.from}→${edge.to}" 的 label 可能与节点 "${node.id}" 的 label 相互覆盖（重叠约 ${overlap}px²）`,
        { stepIndex, path: `steps[${stepIndex}]` }
      ));
    });
  });
}

/**
 * 坐标系/数轴上的点必须用 coord 挂载。
 * 只写 x/y 的话，"顶点在原点""标在刻度上"就只是文案，画面上对不上。
 */
function checkNodeCoord(
  node: Node,
  stepIndex: number,
  nodeIndex: number,
  figureRegistry: Map<string, Node>,
  anchoredFigures: Set<string>,
  coordOccupancy: Map<string, Set<string>>,
  issues: EvalIssue[]
): void {
  const anchor = node.coord;
  if (!anchor) return;

  const path = `steps[${stepIndex}].add[${nodeIndex}].coord`;

  if (!anchor.on) {
    issues.push(issue(
      'error',
      'semantic',
      'COORD_MISSING_FIGURE',
      `节点 "${node.id}" 的 coord 缺少 on（要挂在哪张坐标系/数轴上）`,
      { stepIndex, path }
    ));
    return;
  }

  const figure = figureRegistry.get(anchor.on);
  if (!figure) {
    issues.push(issue(
      'error',
      'semantic',
      'COORD_UNKNOWN_FIGURE',
      `节点 "${node.id}" 挂在尚未绘制的图元 "${anchor.on}" 上，请先用 add 画出该图元`,
      { stepIndex, path }
    ));
    return;
  }

  anchoredFigures.add(anchor.on);

  // polygon 的顶点在 data 里（[[x,y],...]），单个 at 不适用；逐个校验顶点是否落在数据范围内
  if (node.type === 'polygon') {
    const range = figureRange(figure);
    const vertices = Array.isArray(node.data) ? node.data : [];
    vertices.forEach((vertex) => {
      const v = (Array.isArray(vertex) ? vertex : [vertex]).map(Number);
      let bad = v.some((n) => !Number.isFinite(n));
      if (!bad) {
        if (figure.type === 'axes') {
          bad = v.length < 2
            || v[0] < range.x![0] || v[0] > range.x![1]
            || v[1] < range.y![0] || v[1] > range.y![1];
        } else if (figure.type === 'numberLine') {
          bad = v.length < 1 || v[0] < range.value![0] || v[0] > range.value![1];
        }
      }
      if (bad) {
        issues.push(issue(
          'error',
          'semantic',
          'COORD_OUT_OF_RANGE',
          `节点 "${node.id}" 的顶点 ${JSON.stringify(vertex)} 超出图元 "${anchor.on}" 的数据范围`,
          { stepIndex, path }
        ));
      }
    });

    if (node.x !== undefined || node.y !== undefined) {
      issues.push(issue(
        'info',
        'semantic',
        'COORD_WITH_XY',
        `节点 "${node.id}" 同时给了 coord 与 x/y，位置以 coord 为准`,
        { stepIndex, path }
      ));
    }
    return;
  }

  const range = figureRange(figure);
  const values = (Array.isArray(anchor.at) ? anchor.at : [anchor.at]).map(Number);
  let outOfRange = false;

  if (figure.type === 'axes') {
    outOfRange = values.length < 2
      || values[0] < range.x![0] || values[0] > range.x![1]
      || values[1] < range.y![0] || values[1] > range.y![1];
  } else if (figure.type === 'numberLine') {
    outOfRange = values.length < 1 || values[0] < range.value![0] || values[0] > range.value![1];
  } else if (figure.type === 'barChart') {
    outOfRange = values.length < 1 || values[0] < 0 || values[0] > (range.count ?? 0) - 1;
  } else if (figure.type === 'matrix') {
    outOfRange = values.length < 2
      || values[0] < 0 || values[0] >= (range.rows ?? 0)
      || values[1] < 0 || values[1] >= (range.cols ?? 0);
  }

  if (outOfRange) {
    issues.push(issue(
      'error',
      'semantic',
      'COORD_OUT_OF_RANGE',
      `节点 "${node.id}" 的坐标 ${JSON.stringify(anchor.at)} 超出图元 "${anchor.on}" 的数据范围`,
      { stepIndex, path }
    ));
  }

  // square 只画轴对齐的：两个对角在数据空间里的边长必须相等，否则画出来是矩形却叫正方形
  if (node.type === 'square' && figure.type === 'axes') {
    const corner = (Array.isArray(anchor.at) ? anchor.at : [anchor.at]).map(Number);
    const opposite = (Array.isArray(node.data) ? node.data : []).map(Number);
    // 对角也必须落在坐标系的数据范围内：outside 的正方形会画到网格外，变成悬空贴纸
    if (opposite.length >= 2 && Number.isFinite(opposite[0]) && Number.isFinite(opposite[1])) {
      const cornerOut = opposite[0] < range.x![0] || opposite[0] > range.x![1]
        || opposite[1] < range.y![0] || opposite[1] > range.y![1];
      if (cornerOut) {
        issues.push(issue(
          'error',
          'semantic',
          'COORD_OUT_OF_RANGE',
          `节点 "${node.id}" 的对角 ${JSON.stringify(node.data)} 超出图元 "${anchor.on}" 的数据范围，正方形会画到坐标系外；请扩大 axes 的 data 范围以容纳它`,
          { stepIndex, path }
        ));
      }
    }
    if (corner.length >= 2 && opposite.length >= 2) {
      const dx = Math.abs(opposite[0] - corner[0]);
      const dy = Math.abs(opposite[1] - corner[1]);
      if (dx > 0 && dy > 0) {
        const rel = Math.abs(dx - dy) / Math.max(dx, dy);
        if (rel > 1e-6) {
          issues.push(issue(
            'warning',
            'semantic',
            'SQUARE_NOT_SQUARE',
            `节点 "${node.id}" 标为 square，但两对角的数据边长不一致（dx≈${dx.toFixed(3)}, dy≈${dy.toFixed(3)}）；旋转/斜边上的正方形请用 polygon`,
            { stepIndex, path }
          ));
        }
      }
    }
  }

  // 正方形是"面积块"，多个正方形共享同一个角点是正常的，不参与点冲突判定
  if (node.type !== 'square') {
    const key = values.join(',');
    const used = coordOccupancy.get(anchor.on) ?? new Set<string>();
    if (used.has(key)) {
      issues.push(issue(
        'warning',
        'semantic',
        'COORD_COLLISION',
        `图元 "${anchor.on}" 上的坐标 ${key} 已被占用，节点 "${node.id}" 会与之重叠`,
        { stepIndex, path }
      ));
    }
    used.add(key);
    coordOccupancy.set(anchor.on, used);
  }

  if (node.x !== undefined || node.y !== undefined) {
    issues.push(issue(
      'info',
      'semantic',
      'COORD_WITH_XY',
      `节点 "${node.id}" 同时给了 coord 与 x/y，位置以 coord 为准`,
      { stepIndex, path }
    ));
  }
}

function checkSemantics(dsl: DSL, issues: EvalIssue[]): void {
  const knownNodes = new Set<string>();
  const allAddedNodes = new Map<string, number>();
  const nodeRegistry = new Map<string, Node>();
  const visibleEdges: VisibleEdge[] = [];
  const reportedEdgeLabelPairs = new Set<string>();
  const reportedEdgeNodeLabelPairs = new Set<string>();
  const reportedFarLabels = new Set<string>();
  // 图元注册表：coord 必须挂到已绘制的图元上，否则"在坐标系里"只是句文案
  const figureRegistry = new Map<string, Node>();
  const anchoredFigures = new Set<string>();
  const capturedFigures = new Map<string, number>();
  const coordOccupancy = new Map<string, Set<string>>();
  // 节点 -> 它挂在哪个图元上，用于区分"容器"和"内容"
  const anchoredTo = new Map<string, string>();

  // 评分口径对齐真实渲染：先跑一遍本地布局修正，再按修正后的坐标检查重叠/越界
  const allNodes: Node[] = [];
  const allEdges: Edge[] = [];
  dsl.steps.forEach((step) => {
    step.add?.forEach((node) => {
      if (node?.id) allNodes.push(node);
    });
    step.connect?.forEach((edge) => {
      if (edge?.from && edge?.to) allEdges.push(edge);
    });
  });
  const basePositions = layoutOptimizer.optimize(allNodes, allEdges, buildNodeVisibility(dsl));

  // 与渲染共用同一套坐标映射：图元里的点先换算成像素，再交给布局"钉住"
  const allById = new Map<string, Node>(allNodes.map((node) => [node.id, node]));
  const pinned = new Set<string>();
  const initial = new Map(basePositions);
  const squareCenters = new Map<string, Position>();
  const polygonCentroids = new Map<string, Position>();

  allNodes.forEach((node) => {
    const anchor = node.coord;
    if (!anchor?.on) return;

    const figure = allById.get(anchor.on);
    const figurePos = basePositions.get(anchor.on);
    if (!figure || !figurePos) return;

    const frame = toFigureFrame(figurePos, getNodeBox(figure));

    if (node.type === 'square') {
      const rect = mapFigureRect(figure, frame, anchor.at, (node.data as number[]) ?? []);
      if (!rect) return;
      squareCenters.set(node.id, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      initial.set(node.id, squareCenters.get(node.id)!);
    } else if (node.type === 'polygon') {
      const points = mapFigurePolygon(figure, frame, node.data ?? []);
      if (!points) return;
      const c = polygonCentroid(points);
      polygonCentroids.set(node.id, c);
      initial.set(node.id, c);
    } else {
      const point = mapFigurePoint(figure, frame, anchor.at);
      if (!point) return;
      initial.set(node.id, point);
    }

    pinned.add(node.id);
    pinned.add(anchor.on);
  });

  const layoutPositions = pinned.size > 0
    ? layoutOptimizer.optimize(allNodes, allEdges, buildNodeVisibility(dsl), { pinned, initial })
    : basePositions;

  const place = (node: Node): Node => {
    const squareCenter = squareCenters.get(node.id);
    if (squareCenter) return { ...node, x: squareCenter.x, y: squareCenter.y };
    const pc = polygonCentroids.get(node.id);
    if (pc) return { ...node, x: pc.x, y: pc.y };
    const pos = layoutPositions.get(node.id);
    return pos ? { ...node, x: pos.x, y: pos.y } : node;
  };

  dsl.steps.forEach((step, stepIndex) => {
    if (!stepHasAction(step)) {
      issues.push(issue(
        'warning',
        'pedagogy',
        'EMPTY_STEP_ACTION',
        '该步骤没有任何 add/connect/remove/highlight/timeline 动作',
        { stepIndex, path: `steps[${stepIndex}]` }
      ));
    }

    const addCount = step.add?.length ?? 0;
    if (addCount > 2) {
      issues.push(issue(
        'info',
        'pedagogy',
        'TOO_MANY_NODES_PER_STEP',
        `该步骤添加了 ${addCount} 个节点，建议每步 1-2 个概念`,
        { stepIndex, path: `steps[${stepIndex}].add` }
      ));
    }

    step.add?.forEach((node, nodeIndex) => {
      if (!node.id) return;

      if (allAddedNodes.has(node.id)) {
        issues.push(issue(
          'error',
          'semantic',
          'DUPLICATE_NODE_ID',
          `节点 id "${node.id}" 被重复添加`,
          { stepIndex, path: `steps[${stepIndex}].add` }
        ));
      } else {
        allAddedNodes.set(node.id, stepIndex);
      }

      knownNodes.add(node.id);
      nodeRegistry.set(node.id, place(node));

      if (isFigureNodeType(node.type)) {
        figureRegistry.set(node.id, node);
        if (!capturedFigures.has(node.id)) capturedFigures.set(node.id, stepIndex);
      }

      if (node.coord?.on) anchoredTo.set(node.id, node.coord.on);

      checkNodeCoord(node, stepIndex, nodeIndex, figureRegistry, anchoredFigures, coordOccupancy, issues);
    });

    // transform 是"改一个已存在的节点"，不是新增节点；引用不存在就要报错
    step.transform?.forEach((action, actionIndex) => {
      if (!action?.id) return;

      if (!knownNodes.has(action.id)) {
        issues.push(issue(
          'error',
          'semantic',
          'TRANSFORM_UNKNOWN_NODE',
          `transform 引用了当前不可见的节点 "${action.id}"，请先 add 再 transform`,
          { stepIndex, path: `steps[${stepIndex}].transform[${actionIndex}]` }
        ));
        return;
      }

      if (step.remove?.includes(action.id)) {
        issues.push(issue(
          'warning',
          'semantic',
          'TRANSFORM_THEN_REMOVE',
          `节点 "${action.id}" 在同一步 transform 后又被 remove，变形看不到`,
          { stepIndex, path: `steps[${stepIndex}].transform[${actionIndex}]` }
        ));
      }
    });

    step.connect?.forEach((edge) => {
      if (!edge.from || !edge.to) return;

      const removedEndpoint = [edge.from, edge.to].find((nodeId) => step.remove?.includes(nodeId));
      if (removedEndpoint) {
        issues.push(issue(
          'error',
          'semantic',
          'CONNECT_THEN_REMOVE',
          `本步 connect 使用了节点 "${removedEndpoint}"，随后又在 remove 中删除；请将删除延后到后续步骤`,
          { stepIndex, path: `steps[${stepIndex}].connect` }
        ));
      }

      if (!knownNodes.has(edge.from)) {
        issues.push(issue(
          'error',
          'semantic',
          'DANGLING_EDGE_FROM',
          `边引用了尚未添加的节点 from="${edge.from}"`,
          { stepIndex, path: `steps[${stepIndex}].connect` }
        ));
      }

      if (!knownNodes.has(edge.to)) {
        issues.push(issue(
          'error',
          'semantic',
          'DANGLING_EDGE_TO',
          `边引用了尚未添加的节点 to="${edge.to}"`,
          { stepIndex, path: `steps[${stepIndex}].connect` }
        ));
      }

      if (edge.label?.trim()) {
        visibleEdges.push({
          from: edge.from,
          to: edge.to,
          label: edge.label,
          key: `${edge.from}->${edge.to}@${stepIndex}:${visibleEdges.length}`,
          type: edge.type,
        });
      }
    });

    step.remove?.forEach((nodeId) => {
      if (!knownNodes.has(nodeId)) {
        issues.push(issue(
          'warning',
          'semantic',
          'REMOVE_UNKNOWN_NODE',
          `remove 引用了不存在的节点 "${nodeId}"`,
          { stepIndex, path: `steps[${stepIndex}].remove` }
        ));
      } else {
        knownNodes.delete(nodeId);
        nodeRegistry.delete(nodeId);
      }
    });

    step.highlight?.forEach((nodeId) => {
      if (!knownNodes.has(nodeId)) {
        issues.push(issue(
          'warning',
          'semantic',
          'HIGHLIGHT_UNKNOWN_NODE',
          `highlight 引用了当前不可见的节点 "${nodeId}"`,
          { stepIndex, path: `steps[${stepIndex}].highlight` }
        ));
      }
    });

    step.timeline?.forEach((event, eventIndex) => {
      const path = `steps[${stepIndex}].timeline[${eventIndex}]`;
      if (!event.from || !event.to) {
        issues.push(issue('error', 'schema', 'INVALID_TIMELINE', 'timeline 事件缺少 from 或 to', { stepIndex, path }));
        return;
      }

      if (!knownNodes.has(event.from) || !knownNodes.has(event.to)) {
        issues.push(issue(
          'warning',
          'semantic',
          'TIMELINE_UNKNOWN_NODE',
          `timeline 引用了不可见节点 ${event.from} -> ${event.to}`,
          { stepIndex, path }
        ));
      }
    });

    const visibleNodes = [...knownNodes]
      .map((nodeId) => nodeRegistry.get(nodeId))
      .filter((node): node is Node => Boolean(node));
    const layoutNodes = visibleNodes.filter((node) => node.type !== 'square' && node.type !== 'polygon');
    checkVisibleLayout(layoutNodes, stepIndex, issues, anchoredTo);
    checkVisibleEdgeLabels(
      layoutNodes,
      visibleEdges,
      nodeRegistry,
      stepIndex,
      issues,
      reportedEdgeLabelPairs,
      reportedEdgeNodeLabelPairs,
      reportedFarLabels,
      anchoredTo
    );
  });

  // 坐标系/数轴画了却没人挂上去：图元与几何脱节，讲解里的"在原点/在刻度上"都不成立
  figureRegistry.forEach((figure, figureId) => {
    if (figure.type !== 'axes' && figure.type !== 'numberLine') return;
    if (anchoredFigures.has(figureId)) return;

    issues.push(issue(
      'warning',
      'semantic',
      'FIGURE_UNANCHORED',
      `图元 "${figureId}"（${figure.type}）没有任何节点用 coord 挂载，图上的点/线与坐标系无关`,
      { stepIndex: capturedFigures.get(figureId), path: `steps[${capturedFigures.get(figureId)}]` }
    ));
  });
}

function checkPedagogy(dsl: DSL, issues: EvalIssue[]): void {
  const stepCount = dsl.steps.length;

  if (stepCount < 2) {
    issues.push(issue('warning', 'pedagogy', 'TOO_FEW_STEPS', '步骤少于 2 步，难以形成边讲边画节奏'));
  }

  if (stepCount > 12) {
    issues.push(issue('info', 'pedagogy', 'TOO_MANY_STEPS', `步骤较多（${stepCount} 步），可能影响观看体验`));
  }

  const firstStepAdds = dsl.steps[0]?.add?.length ?? 0;
  const totalAdds = dsl.steps.reduce((sum, step) => sum + (step.add?.length ?? 0), 0);

  if (totalAdds > 0 && firstStepAdds / totalAdds > 0.7) {
    issues.push(issue(
      'info',
      'pedagogy',
      'FRONT_LOADED_CONTENT',
      '大部分节点在第一步添加，后续步骤缺乏渐进感',
      { stepIndex: 0 }
    ));
  }

  const emptyTextSteps = dsl.steps.filter((step) => !step.text || step.text.trim() === '').length;
  if (emptyTextSteps > 0) {
    issues.push(issue('error', 'pedagogy', 'EMPTY_STEP_TEXT', `有 ${emptyTextSteps} 个步骤缺少讲解文字`));
  }
}

export function buildEvalResult(
  issues: EvalIssue[],
  parseable: boolean,
  dsl?: DSL
): DSLEvalResult {
  return aggregateResult(issues, parseable, dsl);
}

function aggregateResult(
  issues: EvalIssue[],
  parseable: boolean,
  dsl?: DSL
): DSLEvalResult {
  const categories = {
    parse: scoreCategory('parse', issues),
    schema: scoreCategory('schema', issues),
    semantic: scoreCategory('semantic', issues),
    layout: scoreCategory('layout', issues),
    pedagogy: scoreCategory('pedagogy', issues),
    prompt: scoreCategory('prompt', issues)
  };

  if (!parseable) {
    categories.parse.score = 0;
  }

  const overallScore = parseable
    ? Math.round(
      Object.values(categories).reduce((sum, category) => sum + category.score * category.weight, 0)
    )
    : 0;

  const base: Omit<DSLEvalResult, 'summary'> = {
    parseable,
    overallScore,
    grade: toGrade(overallScore),
    categories,
    issues,
    dsl
  };

  return {
    ...base,
    summary: buildSummary(base)
  };
}

export function evaluateDSLObject(dsl: DSL): DSLEvalResult {
  const issues: EvalIssue[] = [];

  if (!dsl.steps || dsl.steps.length === 0) {
    issues.push(issue('error', 'schema', 'EMPTY_STEPS', 'steps 不能为空'));
    return aggregateResult(issues, true, dsl);
  }

  checkSchema(dsl, issues);
  checkSemantics(dsl, issues);
  checkPedagogy(dsl, issues);

  return aggregateResult(issues, true, dsl);
}

export function evaluateDSL(rawText: string): DSLEvalResult {
  const issues: EvalIssue[] = [];
  checkPromptCompliance(rawText, issues);

  const parsed = safeParseDSL(rawText);
  if (!parsed.success || !parsed.data) {
    issues.push(issue(
      'error',
      'parse',
      'PARSE_FAILED',
      parsed.error ?? '无法解析 DSL JSON'
    ));

    parsed.errors?.slice(1).forEach((message) => {
      issues.push(issue('error', 'parse', 'PARSE_DETAIL', message));
    });

    return aggregateResult(issues, false);
  }

  const objectResult = evaluateDSLObject(parsed.data);
  return aggregateResult([...issues, ...objectResult.issues], true, parsed.data);
}

export function formatEvalReport(result: DSLEvalResult): string {
  const lines = [
    `DSL Evaluation Report`,
    `====================`,
    `Score: ${result.overallScore}/100 (${result.grade})`,
    `Parseable: ${result.parseable ? 'yes' : 'no'}`,
  ];

  if (result.dsl?.title) {
    lines.push(`Title: ${result.dsl.title}`);
  }

  if (result.dsl?.steps) {
    lines.push(`Steps: ${result.dsl.steps.length}`);
  }

  lines.push('', result.summary, '', 'Categories:');

  Object.entries(result.categories).forEach(([name, category]) => {
    lines.push(`- ${name}: ${category.score}/100 (weight ${Math.round(category.weight * 100)}%)`);
  });

  if (result.issues.length > 0) {
    lines.push('', 'Issues:');
    result.issues.forEach((item, index) => {
      const location = item.stepIndex !== undefined ? ` @ step ${item.stepIndex + 1}` : '';
      lines.push(`${index + 1}. [${item.severity}] ${item.code}${location}: ${item.message}`);
    });
  }

  return lines.join('\n');
}
