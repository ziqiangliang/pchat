import { Node, Position, FigureData } from '../types';
import {
  getAxesRanges,
  getBarValues,
  getMatrixRows,
  getNumberLineRange
} from './nodeLabelMetrics';

/**
 * 图元内部留白：绘制（NodeFigures）与坐标映射（这里）必须共用同一份常量，
 * 否则"点在刻度上"会偏移，讲解文字与画面再次对不上。
 */
export const AXES_PADDING = { left: 34, right: 14, top: 14, bottom: 26 };
export const NUMBER_LINE_PADDING = { left: 14, right: 14 };
export const BAR_CHART_PADDING = { top: 22, bottom: 24 };
export const MATRIX_PADDING = { x: 52, y: 22 };

/** 图元在画布上的外框（中心 + 尺寸） */
export interface FigureFrame {
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export function toFigureFrame(pos: Position, box: { width: number; height: number }): FigureFrame {
  return { cx: pos.x, cy: pos.y, width: box.width, height: box.height };
}

/**
 * 把图元的数据坐标换算成画布像素。
 * axes 传 [x, y]；numberLine 传数值；barChart 传柱索引（可选第二个值为柱高）；
 * matrix 传 [行, 列]。返回 null 表示这个图元不支持锚点。
 */
export function mapFigurePoint(
  node: Node,
  frame: FigureFrame,
  at: number | number[] | undefined
): Position | null {
  if (at === undefined || at === null) return null;
  const values = (Array.isArray(at) ? at : [at]).map(Number);
  if (values.some((value) => !Number.isFinite(value))) return null;

  switch (node.type) {
    case 'axes': {
      if (values.length < 2) return null;
      const { x: xRange, y: yRange } = getAxesRanges(node);
      const plotLeft = frame.cx - frame.width / 2 + AXES_PADDING.left;
      const plotRight = frame.cx + frame.width / 2 - AXES_PADDING.right;
      const plotTop = frame.cy - frame.height / 2 + AXES_PADDING.top;
      const plotBottom = frame.cy + frame.height / 2 - AXES_PADDING.bottom;

      // 与 AxesFigure 同口径：两轴等比，正方形在数据空间是正的，画出来也是正的
      const xSpan = xRange[1] - xRange[0];
      const ySpan = yRange[1] - yRange[0];
      const boxWidth = plotRight - plotLeft;
      const boxHeight = plotBottom - plotTop;
      const unit = Math.min(boxWidth / xSpan, boxHeight / ySpan);
      const drawWidth = unit * xSpan;
      const drawHeight = unit * ySpan;
      const originX = plotLeft + (boxWidth - drawWidth) / 2;
      const originY = plotTop + (boxHeight - drawHeight) / 2;

      return {
        x: originX + (values[0] - xRange[0]) * unit,
        y: originY + (yRange[1] - values[1]) * unit
      };
    }

    case 'numberLine': {
      const [min, max] = getNumberLineRange(node);
      const x0 = frame.cx - frame.width / 2 + NUMBER_LINE_PADDING.left;
      const x1 = frame.cx + frame.width / 2 - NUMBER_LINE_PADDING.right;
      const ratio = (values[0] - min) / (max - min);
      return { x: x0 + ratio * (x1 - x0), y: frame.cy };
    }

    case 'barChart': {
      const bars = getBarValues(node);
      const max = Math.max(...bars, 1);
      const baseline = frame.cy + frame.height / 2 - BAR_CHART_PADDING.bottom;
      const top = frame.cy - frame.height / 2 + BAR_CHART_PADDING.top;
      const usable = Math.max(20, baseline - top);
      const slot = frame.width / bars.length;
      const index = Math.round(values[0]);
      const value = values.length >= 2 ? values[1] : bars[index] ?? 0;
      return {
        x: frame.cx - frame.width / 2 + slot * (index + 0.5),
        y: baseline - Math.max(0, value / max) * usable
      };
    }

    case 'matrix': {
      if (values.length < 2) return null;
      const rows = getMatrixRows(node);
      const cols = Math.max(1, ...rows.map((row) => row.length));
      const cellWidth = Math.min(48, (frame.width - MATRIX_PADDING.x) / cols);
      const cellHeight = Math.min(30, (frame.height - MATRIX_PADDING.y) / rows.length);
      const left = frame.cx - (cols * cellWidth) / 2;
      const top = frame.cy - (rows.length * cellHeight) / 2;
      return {
        x: left + cellWidth * (Math.round(values[1]) + 0.5),
        y: top + cellHeight * (Math.round(values[0]) + 0.5)
      };
    }

    default:
      return null;
  }
}

export interface FigureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 两个数据坐标点之间围出的像素矩形，用来画"以某条边为边的正方形" */
export function mapFigureRect(
  node: Node,
  frame: FigureFrame,
  from: number | number[] | undefined,
  to: number | number[] | undefined
): FigureRect | null {
  const a = mapFigurePoint(node, frame, from);
  const b = mapFigurePoint(node, frame, to);
  if (!a || !b) return null;

  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y)
  };
}

/**
 * 多边形的每个顶点都用数据坐标给（data: [[x1,y1],[x2,y2],...]），
 * 依次映射成画布像素。斜边上的正方形、任意三角形靠它表达——
 * square 只能画轴对齐的，旋转的形状必须走 polygon。
 */
export function mapFigurePolygon(
  node: Node,
  frame: FigureFrame,
  vertices: FigureData
): Position[] | null {
  if (!Array.isArray(vertices) || vertices.length < 3) return null;
  const points: Position[] = [];
  for (const v of vertices) {
    const p = mapFigurePoint(node, frame, v as number | number[]);
    if (!p) return null;
    points.push(p);
  }
  return points;
}

/** 多边形顶点的重心：给布局器与相机一个锚点位置（多边形本身不参与节点级分离） */
export function polygonCentroid(points: Position[]): Position {
  const n = points.length || 1;
  return {
    x: points.reduce((sum, p) => sum + p.x, 0) / n,
    y: points.reduce((sum, p) => sum + p.y, 0) / n
  };
}
