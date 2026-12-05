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
export class LayoutOptimizer {
  private config: OptimizerConfig;

  constructor(config: Partial<OptimizerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  optimize(nodes: Node[], edges: Edge[] = [], visibility?: NodeVisibility): Map<string, Position> {
    if (!nodes || nodes.length === 0) {
      return new Map<string, Position>();
    }

    if (!this.config.enabled) {
      return this.extractOriginalPositions(nodes);
    }

    const boxes: Box[] = nodes.map((node) => {
      const { width, height } = getNodeBox(node);
      return {
        id: node.id,
        x: node.x ?? CANVAS_WIDTH / 2,
        y: node.y ?? CANVAS_HEIGHT / 2,
        width,
        height
      };
    });

    for (let iter = 0; iter < this.config.maxIterations; iter++) {
      const separated = this.separate(boxes, visibility);
      const reserved = this.reserveEdgeLabelLanes(boxes, edges);
      this.clampAll(boxes);
      if (!separated && !reserved) break;
    }

    const positions = new Map<string, Position>();
    boxes.forEach((box) => {
      positions.set(box.id, { x: box.x, y: box.y });
    });
    return positions;
  }

  private extractOriginalPositions(nodes: Node[]): Map<string, Position> {
    const positions = new Map<string, Position>();
    nodes.forEach((node) => {
      positions.set(node.id, {
        x: node.x ?? CANVAS_WIDTH / 2,
        y: node.y ?? CANVAS_HEIGHT / 2
      });
    });
    return positions;
  }

  /** 返回是否发生了位移 */
  private separate(boxes: Box[], visibility?: NodeVisibility): boolean {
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

        // 沿穿透更浅的轴分离，位移最小，保留模型原本的版式意图；
        // 一次推到「接触 + 最小间隙」，保证收敛后不会只是勉强贴边
        if (overlapX <= overlapY) {
          const push = (contactX + gapX - Math.abs(dx)) / 2;
          const dir = dx === 0 ? 1 : Math.sign(dx);
          a.x -= dir * push;
          b.x += dir * push;
        } else {
          const push = (contactY + gapY - Math.abs(dy)) / 2;
          const dir = dy === 0 ? 1 : Math.sign(dy);
          a.y -= dir * push;
          b.y += dir * push;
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
  private reserveEdgeLabelLanes(boxes: Box[], edges: Edge[]): boolean {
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
        a.x -= dir * push;
        b.x += dir * push;
      } else {
        const need = (a.height + b.height) / 2 + labelHeight;
        const gap = Math.abs(dy);
        if (gap >= need) return;

        const push = (need - gap) / 2;
        const dir = dy === 0 ? 1 : Math.sign(dy);
        a.y -= dir * push;
        b.y += dir * push;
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

  private clampAll(boxes: Box[]): void {
    const padding = this.config.boundaryPadding;

    boxes.forEach((box) => {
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
