export type NodeType =
  | 'vertex'
  | 'concept'
  | 'dataPoint'
  | 'annotation'
  | 'image'
  | 'process'
  | 'event'
  | 'math'
  | 'axes'
  | 'numberLine'
  | 'barChart'
  | 'matrix'
  | 'brace'
  | 'square'
  | 'polygon';

/** 复合图元：一次画出一个完整坐标系/图表，而不是一个文字盒子 */
export type FigureNodeType =
  | 'axes' | 'numberLine' | 'barChart' | 'matrix' | 'brace' | 'square' | 'polygon';

export const FIGURE_NODE_TYPES: FigureNodeType[] = [
  'axes',
  'numberLine',
  'barChart',
  'matrix',
  'brace',
  'square',
  'polygon'
];

export function isFigureNodeType(type?: NodeType | string | null): type is FigureNodeType {
  return Boolean(type) && (FIGURE_NODE_TYPES as string[]).includes(type as string);
}

export type EdgeType = 'straight' | 'curve' | 'arrow' | 'diagonal';
export type LayoutType = 'geometry' | 'flow' | 'network' | 'data';
export type AnimationType = 'fade' | 'move' | 'scale' | 'draw';

/**
 * 动画速率语义（对齐 Manim 的 rate_func）：
 * - smooth：先加速后减速，适合镜头移动、位置变形
 * - bounce：结尾回弹，适合节点入场
 * - there_and_back：去了再回来，强调"注意这里"
 * - linear：匀速，适合进度类
 */
export type RateFunc = 'smooth' | 'bounce' | 'there_and_back' | 'linear';

export const RATE_FUNCS: RateFunc[] = ['smooth', 'bounce', 'there_and_back', 'linear'];

/** 图元数据：numberLine/axes 用区间，barChart 用一维序列，matrix 用二维表 */
export type FigureData = Array<number | string> | Array<Array<number | string>>;

export interface Position {
  x: number;
  y: number;
}

export interface Size {
  width?: number;
  height?: number;
  radius?: number;
}

export interface NodeStyle {
  color?: string;
  border?: string;
  font?: string;
  opacity?: number;
  fill?: string;
}

export interface AnnotationTarget {
  type: 'node' | 'edge' | 'angle';
  nodeId?: string;
  edgeId?: string;
  angleNodes?: string[];
  position?: 'top' | 'bottom' | 'left' | 'right' | 'auto';
  dx?: number;
  dy?: number;
}

/**
 * 把节点挂到某个图元的坐标空间里。
 * 位置由图元的坐标映射算出，而不是自己写 x/y——否则"顶点在原点"只是句空话。
 */
export interface FigureAnchor {
  /** 图元节点 id（axes / numberLine / barChart / matrix） */
  on: string;
  /** axes 传 [x, y]；numberLine 传数值；barChart 传柱索引；matrix 传 [行, 列]；polygon 不传，顶点放 data */
  at?: number | number[];
}

export interface Node {
  id: string;
  label: string;
  type?: NodeType;
  x?: number;
  y?: number;
  pos?: Position;
  size?: Size;
  style?: NodeStyle;
  domain?: string;
  target?: AnnotationTarget;
  /** 图元的数据：barChart 的柱高、matrix 的二维表、numberLine/axes 的区间 */
  data?: FigureData;
  /** 图元的分项标签：barChart 的类目名、matrix 的列名等 */
  labels?: string[];
  /** 挂在图元坐标系上时的数据坐标 */
  coord?: FigureAnchor;
}

export interface Edge {
  from: string;
  to: string;
  label?: string;
  type?: EdgeType;
  style?: {
    color?: string;
    width?: number;
    dashed?: boolean;
  };
}

export interface Constraint {
  type: 'equalLength' | 'rightAngle' | 'diagonalIntersect' | 'parallel' | 'perpendicular' | 'group' | 'center' | 'horizontal' | 'vertical';
  nodes?: string[];
  pairs?: string[][];
  gap?: number;
  offset?: number;
}

export interface TimelineEvent {
  id: string;
  from: string;
  to: string;
  label?: string;
  direction?: 'forward' | 'backward';
  color?: string;
  delay?: number;
}

export interface LayoutHints {
  type?: LayoutType;
  geometryType?: 'square' | 'triangle' | 'circle' | 'polygon' | 'rectangle';
  constraints?: Constraint[];
}

/**
 * 原地变形：把已存在的节点改成新坐标/新文字/新尺寸，而不是 remove + add 重画。
 * 排序、链表插入、状态机迁移都靠这一条才有"东西在动"的观感。
 */
export interface TransformTarget {
  label?: string;
  x?: number;
  y?: number;
  size?: Size;
  style?: NodeStyle;
  data?: FigureData;
  labels?: string[];
}

export interface TransformAction {
  id: string;
  to: TransformTarget;
  /** 变形时长（毫秒），默认 600 */
  duration?: number;
  rate?: RateFunc;
}

export interface Step {
  text: string;
  add?: Node[];
  connect?: Edge[];
  remove?: string[];
  highlight?: string[];
  transform?: TransformAction[];
  animate?: {
    type: AnimationType;
    target?: string;
    duration?: number;
    /** 覆盖该步入场动画的速率语义 */
    rate?: RateFunc;
  };
  timeline?: TimelineEvent[];
}

/** 正在入场的节点：速率与时长显式带下来，渲染层不必再猜 */
export interface NodeAnimationState {
  type: AnimationType;
  duration?: number;
  rate?: RateFunc;
}

/** 一次变形的令牌：渲染层看到新令牌就把"当前画面"当作起点补间过去 */
export interface NodeTransformState {
  token: number;
  duration: number;
  rate?: RateFunc;
}

export interface Meta {
  title?: string;
  domain?: string;
}

export interface DSL {
  title?: string;
  meta?: Meta;
  layoutHints?: LayoutHints;
  steps: Step[];
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  displayContent?: string;
  timestamp: number;
}

export interface NodeStyleConfig {
  fill: string;
  stroke: string;
  strokeWidth: number;
  fontSize: number;
  fontWeight: string;
  shape: 'circle' | 'rect' | 'diamond' | 'polygon' | 'figure';
  /** 数学公式与图元使用衬线字体，跟正文节点区分开 */
  fontFamily?: string;
}

export const NODE_STYLES: Record<NodeType, NodeStyleConfig> = {
  vertex: {
    fill: '#81C784',
    stroke: '#4CAF50',
    strokeWidth: 2.5,
    fontSize: 12,
    fontWeight: 'bold',
    shape: 'circle'
  },
  concept: {
    fill: '#FFFFFF',
    stroke: '#A1887F',
    strokeWidth: 2,
    fontSize: 14,
    fontWeight: '500',
    shape: 'rect'
  },
  dataPoint: {
    fill: '#64B5F6',
    stroke: '#42A5F5',
    strokeWidth: 2.5,
    fontSize: 12,
    fontWeight: 'bold',
    shape: 'circle'
  },
  annotation: {
    fill: '#FFE082',
    stroke: '#FFB74D',
    strokeWidth: 2,
    fontSize: 11,
    fontWeight: '600',
    shape: 'rect'
  },
  image: {
    fill: '#E1BEE7',
    stroke: '#B39DDB',
    strokeWidth: 2,
    fontSize: 10,
    fontWeight: '500',
    shape: 'rect'
  },
  process: {
    fill: '#FFCCBC',
    stroke: '#FF8A65',
    strokeWidth: 2,
    fontSize: 13,
    fontWeight: '500',
    shape: 'rect'
  },
  event: {
    fill: '#F48FB1',
    stroke: '#EC407A',
    strokeWidth: 2.5,
    fontSize: 11,
    fontWeight: 'bold',
    shape: 'circle'
  },
  // 数学公式：透明底，不要"便利贴"的盒子感；高亮时才出现描边
  math: {
    fill: 'transparent',
    stroke: 'none',
    strokeWidth: 0,
    fontSize: 17,
    fontWeight: '500',
    shape: 'rect',
    fontFamily: "'Newsreader', Georgia, 'Times New Roman', serif"
  },
  // 以下五个是"复合图元"，由 NodeFigure 整块画出来
  axes: {    fill: 'transparent',
    stroke: '#A1887F',
    strokeWidth: 1.6,
    fontSize: 11,
    fontWeight: '500',
    shape: 'figure'
  },
  numberLine: {
    fill: 'transparent',
    stroke: '#A1887F',
    strokeWidth: 1.6,
    fontSize: 11,
    fontWeight: '500',
    shape: 'figure'
  },
  barChart: {
    fill: 'transparent',
    stroke: '#A1887F',
    strokeWidth: 1.6,
    fontSize: 11,
    fontWeight: '500',
    shape: 'figure'
  },
  matrix: {
    fill: 'transparent',
    stroke: '#A1887F',
    strokeWidth: 1.6,
    fontSize: 13,
    fontWeight: '500',
    shape: 'figure',
    fontFamily: "'Newsreader', Georgia, 'Times New Roman', serif"
  },
  brace: {
    fill: 'transparent',
    stroke: '#A1887F',
    strokeWidth: 2,
    fontSize: 12,
    fontWeight: '500',
    shape: 'figure'
  },
  // 以坐标轴上的两点为对角画出的正方形，用来表达"以 a 为边的面积"
  square: {
    fill: '#FFE3D8',
    stroke: '#FF8A65',
    strokeWidth: 1.6,
    fontSize: 13,
    fontWeight: '600',
    shape: 'figure'
  },
  // 任意多边形：顶点用数据坐标给，斜边上的正方形/三角形靠它表达
  polygon: {
    fill: '#E3F2FD',
    stroke: '#64B5F6',
    strokeWidth: 1.6,
    fontSize: 13,
    fontWeight: '600',
    shape: 'figure'
  }
};
