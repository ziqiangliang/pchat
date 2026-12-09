import { Node, Edge, Position, DSL } from '../types';
import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  LAYOUT_OPTIMIZER_ENABLED,
  LAYOUT_NODE_BOUNDARY_PADDING,
  LAYOUT_MAX_ITERATIONS,
  LAYOUT_MIN_HORIZONTAL_GAP,
  LAYOUT_MIN_VERTICAL_GAP,
  NODE_LINE_HEIGHT_RATIO
} from '../config';
import { getNodeBox, calculateTextWidth, EDGE_LABEL_FONT_SIZE } from '../utils/nodeLabelMetrics';

/** nodeId -> 该节点可见的步骤下标集合 */
export type NodeVisibility = Map<string, Set<number>>;

/**
 * 统计每个节点在哪些步骤可见。
 * 模型经常用「同一坐标 + remove 替换」表达同一位置上的时序对象（如握手包），
 * 这些节点从不共存，不能被布局修正推开。
 */
export function buildNodeVisibility(dsl: DSL | null | undefined): NodeVisibility {
  const visibility: NodeVisibility = new Map();
  if (!dsl?.steps) return visibility;

  const open = new Map<string, number>();

  const close = (id: string, start: number, end: number) => {
    const steps = visibility.get(id) ?? new Set<number>();
    for (let i = start; i < end; i++) steps.add(i);
    visibility.set(id, steps);
  };

  dsl.steps.forEach((step, index) => {
    // 与渲染/评测一致：同一步内先 add 后 remove
    step.add?.forEach((node) => {
      if (!node?.id) return;
      if (!open.has(node.id)) open.set(node.id, index);
    });

    step.remove?.forEach((id) => {
      const start = open.get(id);
      if (start === undefined) return;
      close(id, start, index);
      open.delete(id);
    });
  });

  open.forEach((start, id) => close(id, start, dsl.steps.length));

  return visibility;
}

export interface OptimizerConfig {
  enabled: boolean;
  boundaryPadding: number;
  maxIterations: number;
  minHorizontalGap: number;
  minVerticalGap: number;
}

const DEFAULT_CONFIG: OptimizerConfig = {
  enabled: LAYOUT_OPTIMIZER_ENABLED,
  boundaryPadding: LAYOUT_NODE_BOUNDARY_PADDING,
  maxIterations: LAYOUT_MAX_ITERATIONS,
  minHorizontalGap: LAYOUT_MIN_HORIZONTAL_GAP,
  minVerticalGap: LAYOUT_MIN_VERTICAL_GAP
};

interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const LABEL_SAFETY_GAP = 6;
/** 带标签的边，两个端点之间为 label 预留的净空 */
const EDGE_LABEL_LANE_PADDING = 12;

/**
 * 布局修正器（不是布局引擎）
 *
 * 坐标由模型自己给出，这里只做两件本地必须做的事：
 * 1. 按文字度量撑开装不下 label 的节点盒，并把盒子收回画布内；
 * 2. 用「矩形分离」把互相压住的盒子沿穿透更浅的方向推开。
 *
 * 它不发明任何版式（没有 flow / network / geometry / data 分支），
 * 因此不会覆盖模型对结构关系的表达。
 */
export interface OptimizeOptions {
  /** 位置由外部决定（坐标锚点、坐标系），布局只能推开别人，不能推动它们 */
  pinned?: Set<string>;
  /** 起始位置覆盖：把坐标映射算出的像素位置喂进来 */
  initial?: Map<string, Position>;
}

export class LayoutOptimizer {
  private config: OptimizerConfig;

  constructor(config: Partial<OptimizerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  optimize(
    nodes: Node[],
    edges: Edge[] = [],
    visibility?: NodeVisibility,
    options?: OptimizeOptions
  ): Map<string, Position> {
    if (!nodes || nodes.length === 0) {
      return new Map<string, Position>();
    }

    if (!this.config.enabled) {
      return this.extractOriginalPositions(nodes, options?.initial);
    }

    const pinned = options?.pinned ?? new Set<string>();
    // 正方形/多边形的位置由坐标系映射决定，不参与节点级分离（只推开别人）
    const boxes: Box[] = nodes.filter((node) => node.type !== 'square' && node.type !== 'polygon').map((node) => {
      const { width, height } = getNodeBox(node);
      const initial = options?.initial?.get(node.id);
      return {
        id: node.id,
        x: initial?.x ?? node.x ?? CANVAS_WIDTH / 2,
        y: initial?.y ?? node.y ?? CANVAS_HEIGHT / 2,
        width,
        height
      };
    });

    for (let iter = 0; iter < this.config.maxIterations; iter++) {
      const separated = this.separate(boxes, visibility, pinned);
      const reserved = this.reserveEdgeLabelLanes(boxes, edges, pinned);
      this.clampAll(boxes, pinned);
      if (!separated && !reserved) break;
    }

    const positions = new Map<string, Position>();
    boxes.forEach((box) => {
      positions.set(box.id, { x: box.x, y: box.y });
    });
    return positions;
  }

  private extractOriginalPositions(
    nodes: Node[],
    initial?: Map<string, Position>
  ): Map<string, Position> {
    const positions = new Map<string, Position>();
    nodes.forEach((node) => {
      const override = initial?.get(node.id);
      positions.set(node.id, override ?? {
        x: node.x ?? CANVAS_WIDTH / 2,
        y: node.y ?? CANVAS_HEIGHT / 2
      });
    });
    return positions;
  }

  /** 返回是否发生了位移 */
  private separate(boxes: Box[], visibility?: NodeVisibility, pinned?: Set<string>): boolean {
    const gapX = this.config.minHorizontalGap;
    const gapY = this.config.minVerticalGap;
    let moved = false;

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];

        if (!this.canCoexist(a.id, b.id, visibility)) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const contactX = (a.width + b.width) / 2;
        const contactY = (a.height + b.height) / 2;
        // 评测按 4px 容差判定"文字互压"，这里留 6px 安全余量
        const overlapX = contactX + LABEL_SAFETY_GAP - Math.abs(dx);
        const overlapY = contactY + LABEL_SAFETY_GAP - Math.abs(dy);
        // 只有真的压住（或贴得过近）才推开，避免把模型排好的版式无意义地挪动
        if (overlapX <= 0 || overlapY <= 0) continue;

        const aPinned = Boolean(pinned?.has(a.id));
        const bPinned = Boolean(pinned?.has(b.id));
        // 两边都固定就放行：锚点必须落在它声明的刻度上
        if (aPinned && bPinned) continue;

        // 沿穿透更浅的轴分离，位移最小，保留模型原本的版式意图；
        // 一次推到「接触 + 最小间隙」，保证收敛后不会只是勉强贴边
        if (overlapX <= overlapY) {
          const distance = contactX + gapX - Math.abs(dx);
          const dir = dx === 0 ? 1 : Math.sign(dx);
          const weightA = aPinned ? 0 : bPinned ? 2 : 1;
          const weightB = bPinned ? 0 : aPinned ? 2 : 1;
          a.x -= dir * distance / (weightA + weightB) * weightA;
          b.x += dir * distance / (weightA + weightB) * weightB;
        } else {
          const distance = contactY + gapY - Math.abs(dy);
          const dir = dy === 0 ? 1 : Math.sign(dy);
          const weightA = aPinned ? 0 : bPinned ? 2 : 1;
          const weightB = bPinned ? 0 : aPinned ? 2 : 1;
          a.y -= dir * distance / (weightA + weightB) * weightA;
          b.y += dir * distance / (weightA + weightB) * weightB;
        }
        moved = true;
      }
    }

    return moved;
  }

  /**
   * 带 label 的边必须在两个端点之间留出放置文字的空间，
   * 否则标签无论画在边的哪个位置都会压住某一端的节点。
   */
  private reserveEdgeLabelLanes(boxes: Box[], edges: Edge[], pinned?: Set<string>): boolean {
    if (!edges || edges.length === 0) return false;

    const byId = new Map<string, Box>();
    boxes.forEach((box) => byId.set(box.id, box));

    let moved = false;

    edges.forEach((edge) => {
      const label = edge.label?.trim();
      if (!label) return;

      const a = byId.get(edge.from);
      const b = byId.get(edge.to);
      if (!a || !b || a === b) return;
      if (pinned?.has(a.id) && pinned.has(b.id)) return;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const labelWidth = calculateTextWidth(label, EDGE_LABEL_FONT_SIZE) + EDGE_LABEL_LANE_PADDING;
      const labelHeight = EDGE_LABEL_FONT_SIZE * NODE_LINE_HEIGHT_RATIO + EDGE_LABEL_LANE_PADDING;

      if (Math.abs(dx) >= Math.abs(dy)) {
        const need = (a.width + b.width) / 2 + labelWidth;
        const gap = Math.abs(dx);
        if (gap >= need) return;

        const push = (need - gap) / 2;
        const dir = dx === 0 ? 1 : Math.sign(dx);
        if (!pinned?.has(a.id)) a.x -= dir * push * (pinned?.has(b.id) ? 2 : 1);
        if (!pinned?.has(b.id)) b.x += dir * push * (pinned?.has(a.id) ? 2 : 1);
      } else {
        const need = (a.height + b.height) / 2 + labelHeight;
        const gap = Math.abs(dy);
        if (gap >= need) return;

        const push = (need - gap) / 2;
        const dir = dy === 0 ? 1 : Math.sign(dy);
        if (!pinned?.has(a.id)) a.y -= dir * push * (pinned?.has(b.id) ? 2 : 1);
        if (!pinned?.has(b.id)) b.y += dir * push * (pinned?.has(a.id) ? 2 : 1);
      }

      moved = true;
    });

    return moved;
  }

  private canCoexist(a: string, b: string, visibility?: NodeVisibility): boolean {
    if (!visibility) return true;

    const stepsA = visibility.get(a);
    const stepsB = visibility.get(b);
    // 缺省视为一直可见，保守处理
    if (!stepsA || !stepsB) return true;

    const [small, large] = stepsA.size <= stepsB.size ? [stepsA, stepsB] : [stepsB, stepsA];
    for (const step of small) {
      if (large.has(step)) return true;
    }
    return false;
  }

  private clampAll(boxes: Box[], pinned?: Set<string>): void {
    const padding = this.config.boundaryPadding;

    boxes.forEach((box) => {
      // 锚点必须留在它声明的刻度上，收进画布的活交给坐标系本身
      if (pinned?.has(box.id)) return;

      const minX = padding + box.width / 2;
      const maxX = CANVAS_WIDTH - padding - box.width / 2;
      const minY = padding + box.height / 2;
      const maxY = CANVAS_HEIGHT - padding - box.height / 2;

      box.x = minX <= maxX ? Math.max(minX, Math.min(box.x, maxX)) : CANVAS_WIDTH / 2;
      box.y = minY <= maxY ? Math.max(minY, Math.min(box.y, maxY)) : CANVAS_HEIGHT / 2;
    });
  }
}

export const layoutOptimizer = new LayoutOptimizer();
