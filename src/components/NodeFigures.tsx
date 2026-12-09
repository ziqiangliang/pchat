import React from 'react';
import { Node } from '../types';
import {
  getAxesRanges,
  getBarValues,
  getMatrixRows,
  getNumberLineRange
} from '../utils/nodeLabelMetrics';
import {
  AXES_PADDING,
  BAR_CHART_PADDING,
  MATRIX_PADDING,
  NUMBER_LINE_PADDING
} from '../utils/figureGeometry';

export interface NodeFigureProps {
  node: Node;
  cx: number;
  cy: number;
  width: number;
  height: number;
  opacity: number;
  /** 线条颜色：高亮时会换成强调色 */
  stroke: string;
  textColor: string;
  highlighted: boolean;
}

const GRID_COLOR = '#EDE7E0';
const AXIS_COLOR = '#A1887F';
const MUTED = '#8B92A5';
const ACCENT = '#FF8A65';
const ACCENT_SOFT = '#FFE3D8';
const FIGURE_FONT = "'Instrument Sans', -apple-system, sans-serif";

function formatTick(value: number): string {
  if (Math.abs(value) < 1e-9) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** 刻度步长：1、2、5、10 的倍数，保证 10 个刻度以内 */
function niceStep(span: number): number {
  if (span <= 0) return 1;
  const raw = span / 8;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const candidates = [1, 2, 5, 10];
  const step = candidates.map((item) => item * pow).find((item) => item >= raw);
  return step ?? pow * 10;
}

function ticksBetween(min: number, max: number, step: number): number[] {
  const ticks: number[] = [];
  const start = Math.ceil(min / step) * step;
  for (let value = start; value <= max + 1e-9; value += step) {
    ticks.push(Math.round(value * 1000) / 1000);
  }
  return ticks;
}

function arrowHead(x: number, y: number, dir: 'right' | 'up', color: string): React.ReactNode {
  const points = dir === 'right'
    ? `${x},${y} ${x - 7},${y - 3.6} ${x - 7},${y + 3.6}`
    : `${x},${y} ${x - 3.6},${y + 7} ${x + 3.6},${y + 7}`;
  return <polygon points={points} fill={color} />;
}

const NumberLineFigure: React.FC<NodeFigureProps> = ({
  node, cx, cy, width, opacity, stroke, textColor
}) => {
  const [min, max] = getNumberLineRange(node);
  const x0 = cx - width / 2 + NUMBER_LINE_PADDING.left;
  const x1 = cx + width / 2 - NUMBER_LINE_PADDING.right;
  const y = cy;
  const toX = (value: number) => x0 + ((value - min) / (max - min)) * (x1 - x0);
  const ticks = ticksBetween(min, max, niceStep(max - min));

  return (
    <g opacity={opacity}>
      <line x1={x0} y1={y} x2={x1 - 2} y2={y} stroke={stroke} strokeWidth={1.6} />
      {arrowHead(x1, y, 'right', stroke)}
      {ticks.map((value) => (
        <g key={`tick-${value}`}>
          <line x1={toX(value)} y1={y - 5} x2={toX(value)} y2={y + 5} stroke={stroke} strokeWidth={1.4} />
          <text
            x={toX(value)}
            y={y + 20}
            textAnchor="middle"
            fontSize={10}
            fill={MUTED}
            fontFamily={FIGURE_FONT}
          >
            {formatTick(value)}
          </text>
        </g>
      ))}
      {node.label && (
        <text
          x={x1}
          y={y - 14}
          textAnchor="end"
          fontSize={12}
          fontWeight={600}
          fill={textColor}
          fontFamily={FIGURE_FONT}
        >
          {node.label}
        </text>
      )}
    </g>
  );
};

const AxesFigure: React.FC<NodeFigureProps> = ({
  node, cx, cy, width, height, opacity, stroke, textColor
}) => {
  const { x: xRange, y: yRange } = getAxesRanges(node);
  const plotLeft = cx - width / 2 + AXES_PADDING.left;
  const plotRight = cx + width / 2 - AXES_PADDING.right;
  const plotBottom = cy + height / 2 - AXES_PADDING.bottom;
  const plotTop = cy - height / 2 + AXES_PADDING.top;

  // 两轴等比：正方形/圆在数据空间是正的，画到纸上也必须还是正的
  const xSpan = xRange[1] - xRange[0];
  const ySpan = yRange[1] - yRange[0];
  const boxWidth = plotRight - plotLeft;
  const boxHeight = plotBottom - plotTop;
  const unit = Math.min(boxWidth / xSpan, boxHeight / ySpan);
  const drawWidth = unit * xSpan;
  const drawHeight = unit * ySpan;
  const originX = plotLeft + (boxWidth - drawWidth) / 2;
  const originY = plotTop + (boxHeight - drawHeight) / 2;

  const toX = (value: number) => originX + (value - xRange[0]) * unit;
  const toY = (value: number) => originY + (yRange[1] - value) * unit;

  const axisY = toY(0);
  const axisX = toX(0);
  const xStep = niceStep(xRange[1] - xRange[0]);
  const yStep = niceStep(yRange[1] - yRange[0]);
  const xTicks = ticksBetween(xRange[0], xRange[1], xStep);
  const yTicks = ticksBetween(yRange[0], yRange[1], yStep);

  return (
    <g opacity={opacity}>
      {xTicks.map((value) => (
        <line
          key={`gx-${value}`}
          x1={toX(value)} y1={originY} x2={toX(value)} y2={originY + drawHeight}
          stroke={GRID_COLOR} strokeWidth={1}
        />
      ))}
      {yTicks.map((value) => (
        <line
          key={`gy-${value}`}
          x1={originX} y1={toY(value)} x2={originX + drawWidth} y2={toY(value)}
          stroke={GRID_COLOR} strokeWidth={1}
        />
      ))}

      <line x1={originX} y1={axisY} x2={originX + drawWidth - 2} y2={axisY} stroke={stroke} strokeWidth={1.8} />
      {arrowHead(originX + drawWidth, axisY, 'right', stroke)}
      <line x1={axisX} y1={originY + drawHeight} x2={axisX} y2={originY + 2} stroke={stroke} strokeWidth={1.8} />
      {arrowHead(axisX, originY, 'up', stroke)}

      {xTicks.map((value) => (
        value === 0 ? null : (
          <text
            key={`tx-${value}`}
            x={toX(value)}
            y={axisY + 14}
            textAnchor="middle"
            fontSize={9}
            fill={MUTED}
            fontFamily={FIGURE_FONT}
          >
            {formatTick(value)}
          </text>
        )
      ))}
      {yTicks.map((value) => (
        value === 0 ? null : (
          <text
            key={`ty-${value}`}
            x={axisX - 8}
            y={toY(value) + 3}
            textAnchor="end"
            fontSize={9}
            fill={MUTED}
            fontFamily={FIGURE_FONT}
          >
            {formatTick(value)}
          </text>
        )
      ))}

      {node.label && (
        <text
          x={cx - width / 2}
          y={cy - height / 2 + 10}
          fontSize={12}
          fontWeight={600}
          fill={textColor}
          fontFamily={FIGURE_FONT}
        >
          {node.label}
        </text>
      )}
    </g>
  );
};

const BarChartFigure: React.FC<NodeFigureProps> = ({
  node, cx, cy, width, height, opacity, textColor
}) => {
  const values = getBarValues(node);
  const max = Math.max(...values, 1);
  const baseline = cy + height / 2 - BAR_CHART_PADDING.bottom;
  const top = cy - height / 2 + BAR_CHART_PADDING.top;
  const usable = Math.max(20, baseline - top);
  const slot = width / values.length;
  const barWidth = Math.min(36, slot * 0.56);
  const left = cx - width / 2;

  return (
    <g opacity={opacity}>
      <line x1={left} y1={baseline} x2={left + width} y2={baseline} stroke={AXIS_COLOR} strokeWidth={1.4} />
      {values.map((value, index) => {
        const barHeight = Math.max(2, (value / max) * usable);
        const x = left + slot * (index + 0.5);
        const label = node.labels?.[index];

        return (
          <g key={`bar-${index}`}>
            <rect
              x={x - barWidth / 2}
              y={baseline - barHeight}
              width={barWidth}
              height={barHeight}
              rx={3}
              fill={ACCENT_SOFT}
              stroke={ACCENT}
              strokeWidth={1.4}
            />
            <text
              x={x}
              y={baseline - barHeight - 6}
              textAnchor="middle"
              fontSize={10}
              fontWeight={600}
              fill={textColor}
              fontFamily={FIGURE_FONT}
            >
              {formatTick(value)}
            </text>
            {label && (
              <text
                x={x}
                y={baseline + 14}
                textAnchor="middle"
                fontSize={9}
                fill={MUTED}
                fontFamily={FIGURE_FONT}
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
      {node.label && (
        <text
          x={left}
          y={cy - height / 2 + 10}
          fontSize={12}
          fontWeight={600}
          fill={textColor}
          fontFamily={FIGURE_FONT}
        >
          {node.label}
        </text>
      )}
    </g>
  );
};

const MatrixFigure: React.FC<NodeFigureProps> = ({
  node, cx, cy, width, height, opacity, stroke, textColor
}) => {
  const rows = getMatrixRows(node);
  const cols = Math.max(1, ...rows.map((row) => row.length));
  const cellWidth = Math.min(48, (width - MATRIX_PADDING.x) / cols);
  const cellHeight = Math.min(30, (height - MATRIX_PADDING.y) / rows.length);
  const gridWidth = cols * cellWidth;
  const gridHeight = rows.length * cellHeight;
  const left = cx - gridWidth / 2;
  const top = cy - gridHeight / 2;
  const bracketGap = 6;
  const bracketSize = 9;

  const leftBracket = `M ${left - bracketGap} ${top - bracketSize} L ${left - bracketGap - 5} ${top - bracketSize} L ${left - bracketGap - 5} ${top + gridHeight + bracketSize} L ${left - bracketGap} ${top + gridHeight + bracketSize}`;
  const rightBracket = `M ${left + gridWidth + bracketGap} ${top - bracketSize} L ${left + gridWidth + bracketGap + 5} ${top - bracketSize} L ${left + gridWidth + bracketGap + 5} ${top + gridHeight + bracketSize} L ${left + gridWidth + bracketGap} ${top + gridHeight + bracketSize}`;

  return (
    <g opacity={opacity}>
      <path d={leftBracket} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinecap="round" />
      <path d={rightBracket} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinecap="round" />
      {rows.map((row, rowIndex) => (
        row.map((cell, colIndex) => (
          <text
            key={`cell-${rowIndex}-${colIndex}`}
            x={left + cellWidth * (colIndex + 0.5)}
            y={top + cellHeight * (rowIndex + 0.5)}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={14}
            fill={textColor}
            fontFamily="'Newsreader', Georgia, serif"
          >
            {String(cell)}
          </text>
        ))
      ))}
      {node.label && (
        <text
          x={left - bracketGap - 16}
          y={cy}
          textAnchor="end"
          dominantBaseline="central"
          fontSize={14}
          fontWeight={600}
          fill={textColor}
          fontFamily="'Newsreader', Georgia, serif"
        >
          {node.label}
        </text>
      )}
    </g>
  );
};

const BraceFigure: React.FC<NodeFigureProps> = ({
  node, cx, cy, width, height, opacity, stroke, textColor
}) => {
  const x0 = cx - width / 2;
  const x1 = cx + width / 2;
  const yTop = cy - height / 2 + 8;
  const yMid = yTop + 12;
  const mid = cx;

  const path = [
    `M ${x0} ${yTop}`,
    `C ${x0} ${yTop + 7}, ${x0 + 6} ${yMid}, ${x0 + 14} ${yMid}`,
    `L ${mid - 10} ${yMid}`,
    `C ${mid - 4} ${yMid}, ${mid} ${yMid + 4}, ${mid} ${yMid + 10}`,
    `C ${mid} ${yMid + 4}, ${mid + 4} ${yMid}, ${mid + 10} ${yMid}`,
    `L ${x1 - 14} ${yMid}`,
    `C ${x1 - 6} ${yMid}, ${x1} ${yTop + 7}, ${x1} ${yTop}`
  ].join(' ');

  return (
    <g opacity={opacity}>
      <path d={path} fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" />
      {node.label && (
        <text
          x={cx}
          y={cy + height / 2 - 4}
          textAnchor="middle"
          fontSize={12}
          fontWeight={500}
          fill={textColor}
          fontFamily={FIGURE_FONT}
        >
          {node.label}
        </text>
      )}
    </g>
  );
};

/** 复合图元：按 node.type 整块画出坐标系/数轴/柱状图/矩阵/花括号 */
export const NodeFigure: React.FC<NodeFigureProps> = (props) => {
  const className = `node-figure${props.highlighted ? ' is-highlighted' : ''}`;

  return (
    <g className={className}>
      {props.node.type === 'numberLine' && <NumberLineFigure {...props} />}
      {props.node.type === 'axes' && <AxesFigure {...props} />}
      {props.node.type === 'barChart' && <BarChartFigure {...props} />}
      {props.node.type === 'matrix' && <MatrixFigure {...props} />}
      {props.node.type === 'brace' && <BraceFigure {...props} />}
    </g>
  );
};
