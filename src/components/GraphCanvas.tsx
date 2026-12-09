import React, { useMemo, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Node,
  Edge,
  Position,
  DSL,
  TimelineEvent,
  NODE_STYLES,
  NodeAnimationState,
  NodeTransformState,
  RateFunc,
  isFigureNodeType
} from '../types';
import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  NODE_LINE_HEIGHT_RATIO,
  NODE_ANIMATION_DURATION,
  ANNOTATION_OFFSET,
  DEFAULT_NODE_RADIUS,
  ANCHORED_POINT_RADIUS
} from '../config';
import {
  getNodeBox,
  getNodeLabelBounds,
  getCurveControlPoint,
  placeEdgeLabel,
  wrapLabel,
  getMathFontSize,
  EDGE_LABEL_Y_OFFSET,
  type LabelBounds,
  type EdgeLabelPlacement as Placement
} from '../utils/nodeLabelMetrics';
import {
  parseMathRuns,
  isMathNode,
  MATH_SCRIPT_SCALE,
  MATH_SUP_SHIFT,
  MATH_SUB_SHIFT
} from '../utils/mathText';
import { easeByRate, rateToCssTiming, defaultEntranceRate } from '../utils/animationRate';
import { layoutOptimizer, buildNodeVisibility } from '../engines/layoutOptimizer';
import {
  toFigureFrame,
  mapFigurePoint,
  mapFigureRect,
  mapFigurePolygon,
  polygonCentroid,
  type FigureRect
} from '../utils/figureGeometry';
import { useCanvasGesture } from '../hooks/useCanvasGesture';
import { NodeFigure } from './NodeFigures';

/** 低于该缩放比例时进入聚焦态 */
const FOCUS_SCALE_THRESHOLD = 0.72;
/** 桌面端镜头跟随只对"小范围"的步骤生效，整图讲解保持全景 */
const CAMERA_COVERAGE_LIMIT = 0.62;
/** 边笔迹动画时长：按边长伸缩，短边快、长边慢 */
const EDGE_DRAW_MIN_MS = 320;
const EDGE_DRAW_MAX_MS = 720;

/** 节点在一次 transform 里要变形的快照 */
interface FrameSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

interface MorphState {
  from: FrameSnapshot;
  to: FrameSnapshot;
  start: number;
  duration: number;
  rate: RateFunc;
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

/** 变形进度按 rate_func 缓动，位置和尺寸共用同一条曲线 */
const morphEase = (morph: MorphState, at: number): number =>
  easeByRate(clamp01((at - morph.start) / morph.duration), morph.rate);

interface AnimatedEdgePathProps {
  d: string;
  length: number;
  stroke: string;
  strokeWidth: number;
  dashed: boolean;
  visible: boolean;
  highlighted: boolean;
  drawKey: number;
  hasArrow: boolean;
}

/**
 * 边入场：用 stroke-dashoffset 把线"画"出来。
 * 画完之前不挂箭头，避免箭头提前落在终点、线再追过去。
 */
const AnimatedEdgePath: React.FC<AnimatedEdgePathProps> = ({
  d,
  length,
  stroke,
  strokeWidth,
  dashed,
  visible,
  highlighted,
  drawKey,
  hasArrow
}) => {
  const [settledKey, setSettledKey] = useState(0);
  const drawing = drawKey > 0 && !dashed && settledKey !== drawKey;
  const duration = Math.min(
    EDGE_DRAW_MAX_MS,
    Math.max(EDGE_DRAW_MIN_MS, Math.round(length * 1.2))
  );

  return (
    <path
      d={d}
      pathLength={drawing ? 1 : undefined}
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeDasharray={dashed ? '5,5' : undefined}
      markerEnd={
        hasArrow && !drawing
          ? (highlighted ? 'url(#arrowhead-highlighted)' : 'url(#arrowhead)')
          : undefined
      }
      opacity={visible ? 1 : 0}
      className={[
        'edge-path',
        highlighted ? 'is-highlighted' : '',
        drawing ? 'edge-draw' : ''
      ].filter(Boolean).join(' ')}
      style={drawing ? { animationDuration: `${duration}ms` } : undefined}
      onAnimationEnd={() => setSettledKey(drawKey)}
    />
  );
};

interface GraphCanvasProps {
  dsl: DSL | null;
  nodes: Map<string, Node>;
  edges: Edge[];
  visibleNodeIds: Set<string>;
  visibleEdgeIds: Set<string>;
  highlightedNodes: Set<string>;
  highlightedEdges: Set<string>;
  nodeAnimations: Map<string, NodeAnimationState>;
  nodeTransforms: Map<string, NodeTransformState>;
  activeTimelineEvents: TimelineEvent[];
  timelineAnimations: Map<string, { progress: number }>;
  currentText: string;
  currentStep: number;
  onPrevStep?: () => void;
  onNextStep?: () => void;
}

const GraphCanvasComponent: React.FC<GraphCanvasProps> = ({
  dsl,
  nodes,
  edges,
  visibleNodeIds,
  visibleEdgeIds,
  highlightedNodes,
  highlightedEdges,
  nodeAnimations,
  nodeTransforms,
  activeTimelineEvents,
  timelineAnimations,
  currentText,
  currentStep,
  onPrevStep,
  onNextStep
}) => {
  const {
    viewport,
    fitScale,
    viewSize,
    containerRef,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    zoomIn,
    zoomOut,
    resetViewport,
    focusContent,
    fitToView
  } = useCanvasGesture(CANVAS_WIDTH, CANVAS_HEIGHT);

  // 缩放低于阈值时进入聚焦态，只强调当前步骤的元素
  const focusMode = viewport.scale < FOCUS_SCALE_THRESHOLD;

  const nodesKey = useMemo(() => {
    if (!nodes || nodes.size === 0) return '';
    const nodeData = Array.from(nodes.entries()).map(([id, node]) => 
      `${id}:${node.label}:${node.type}:${node.x}:${node.y}`
    ).join('|');
    return nodeData;
  }, [nodes]);

  const edgesKey = useMemo(() => {
    if (!edges || edges.length === 0) return '';
    return edges.map(e => `${e.from}-${e.to}`).join('|');
  }, [edges]);

  // 只有会同时出现在同一屏上的节点才需要互相避让
  const nodeVisibility = useMemo(() => buildNodeVisibility(dsl), [dsl]);

  // 边笔迹动画：记录每条边已经画过几次，以及上一帧可见的边集合
  const edgeDrawVersionsRef = useRef<Map<string, number>>(new Map());
  const prevVisibleEdgeIdsRef = useRef<Set<string>>(new Set());

  const geometry = useMemo(() => {
    const allNodes = nodes ? Array.from(nodes.values()) : [];
    const posMap = new Map<string, Position>();
    const squareRects = new Map<string, FigureRect>();
    const polygonPoints = new Map<string, Position[]>();

    if (!Array.isArray(allNodes)) {
      return { positions: posMap, squareRects, polygonPoints };
    }

    if (allNodes.length === 0) {
      return { positions: posMap, squareRects, polygonPoints };
    }

    // 为缺失坐标的节点补默认位置（不可变副本，避免渲染阶段修改 store 对象）
    const processedNodes = allNodes.map((node, index) => {
      if (node.x !== undefined && node.y !== null && node.y !== undefined) {
        return node;
      }

      return {
        ...node,
        x: 100 + (index % 4) * 160,
        y: 80 + Math.floor(index / 4) * 120,
      };
    });

    const byId = new Map(processedNodes.map((node) => [node.id, node]));

    // 第一遍：按模型给的坐标做常规布局
    const basePositions = layoutOptimizer.optimize(processedNodes, edges, nodeVisibility);

    // 第二遍：带 coord 的节点由坐标系映射算出像素位置，之后不再被推走
    const pinned = new Set<string>();
    const anchored = new Map<string, Position>();

    processedNodes.forEach((node) => {
      const figureId = node.coord?.on;
      if (!figureId || !node.coord) return;

      const figure = byId.get(figureId);
      const figurePos = basePositions.get(figureId);
      if (!figure || !figurePos) return;

      const frame = toFigureFrame(figurePos, getNodeBox(figure));

      if (node.type === 'square') {
        const rect = mapFigureRect(figure, frame, node.coord.at, (node.data as number[]) ?? []);
        if (!rect) return;
        squareRects.set(node.id, rect);
        anchored.set(node.id, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      } else if (node.type === 'polygon') {
        const points = mapFigurePolygon(figure, frame, node.data ?? []);
        if (!points) return;
        polygonPoints.set(node.id, points);
        anchored.set(node.id, polygonCentroid(points));
      } else {
        const point = mapFigurePoint(figure, frame, node.coord.at);
        if (!point) return;
        anchored.set(node.id, point);
      }

      pinned.add(node.id);
      // 坐标系本身也钉住，否则锚点会跟着它一起漂
      pinned.add(figureId);
    });

    let finalPositions = basePositions;
    if (pinned.size > 0) {
      const initial = new Map(basePositions);
      anchored.forEach((pos, id) => initial.set(id, pos));
      finalPositions = layoutOptimizer.optimize(processedNodes, edges, nodeVisibility, {
        pinned,
        initial
      });
    }

    finalPositions.forEach((pos, id) => {
      posMap.set(id, pos);
    });

    // 正方形被布局器跳过，位置只来自坐标系映射
    anchored.forEach((pos, id) => posMap.set(id, pos));

    allNodes
      .filter(node => node && node.type === 'annotation' && node.target)
      .forEach(annotation => {
        if (!annotation || !annotation.id) return;

        if (annotation.x !== undefined && annotation.y !== undefined) {
          return;
        }

        const target = annotation.target!;
        if (target && target.nodeId) {
          const targetPos = posMap.get(target.nodeId);
          if (targetPos) {
            const dx = target.dx || 0;
            const dy = target.dy || -ANNOTATION_OFFSET;
            posMap.set(annotation.id, {
              x: targetPos.x + dx,
              y: targetPos.y + dy
            });
          }
        }
      });

    return { positions: posMap, squareRects, polygonPoints };
  }, [nodesKey, edgesKey, nodes, edges, nodeVisibility]);

  const { positions, squareRects, polygonPoints } = geometry;

  const safeEdges = Array.isArray(edges) ? edges : [];
  const safeNodes = nodes ? Array.from(nodes.values()) : [];
  const safeVisibleNodeIds = visibleNodeIds instanceof Set ? visibleNodeIds : new Set<string>();
  const safeVisibleEdgeIds = visibleEdgeIds instanceof Set ? visibleEdgeIds : new Set<string>();

  // ==================== 原地变形（transform） ====================
  // 节点数据在 store 里已经是新状态，这里负责把"上一帧的画面"补间过去，
  // 而不是让节点消失再重画。
  const [morphNow, setMorphNow] = useState(0);
  const morphsRef = useRef<Map<string, MorphState>>(new Map());
  const prevRenderedRef = useRef<Map<string, FrameSnapshot>>(new Map());
  const seenTransformTokensRef = useRef<Map<string, number>>(new Map());
  const morphFrameRef = useRef<number | null>(null);

  const startMorphLoop = useCallback(() => {
    if (morphFrameRef.current !== null) return;

    const tick = () => {
      const now = performance.now();
      let active = false;

      morphsRef.current.forEach((morph, id) => {
        if (now - morph.start >= morph.duration) {
          morphsRef.current.delete(id);
          prevRenderedRef.current.set(id, { ...morph.to });
        } else {
          active = true;
        }
      });

      setMorphNow(now);
      morphFrameRef.current = active ? requestAnimationFrame(tick) : null;
    };

    morphFrameRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => () => {
    if (morphFrameRef.current !== null) cancelAnimationFrame(morphFrameRef.current);
  }, []);

  useEffect(() => {
    morphsRef.current.clear();
    prevRenderedRef.current.clear();
    seenTransformTokensRef.current.clear();
  }, [dsl]);

  const renderPositions = useMemo(() => {
    if (morphsRef.current.size === 0) return positions;

    const map = new Map(positions);
    morphsRef.current.forEach((morph, id) => {
      const t = morphEase(morph, morphNow);
      map.set(id, {
        x: lerp(morph.from.x, morph.to.x, t),
        y: lerp(morph.from.y, morph.to.y, t)
      });
    });
    return map;
  }, [positions, morphNow]);

  useLayoutEffect(() => {
    const now = performance.now();
    let started = false;

    nodeTransforms.forEach((state, id) => {
      if (seenTransformTokensRef.current.get(id) === state.token) return;
      seenTransformTokensRef.current.set(id, state.token);

      const node = nodes.get(id);
      const targetPos = positions.get(id);
      if (!node || !targetPos) return;

      // 正在变形的节点拿当前插值位置做新起点，否则用上一帧画面
      const active = morphsRef.current.get(id);
      const from = active
        ? {
          x: lerp(active.from.x, active.to.x, morphEase(active, now)),
          y: lerp(active.from.y, active.to.y, morphEase(active, now)),
          width: lerp(active.from.width, active.to.width, morphEase(active, now)),
          height: lerp(active.from.height, active.to.height, morphEase(active, now)),
          label: morphEase(active, now) < 0.5 ? active.from.label : active.to.label
        }
        : prevRenderedRef.current.get(id);

      if (!from) return;

      const box = getNodeBox(node);
      morphsRef.current.set(id, {
        from,
        to: {
          x: targetPos.x,
          y: targetPos.y,
          width: box.width,
          height: box.height,
          label: node.label || ''
        },
        start: now,
        duration: Math.max(120, state.duration),
        rate: state.rate || 'smooth'
      });
      started = true;
    });

    if (started) {
      setMorphNow(now);
      startMorphLoop();
    }

    // 记录这一帧真正显示的位置与尺寸，供下一次 transform 当作起点。
    // 新启动的变形按 t=0 记录（即 from），不然第二次变形会从终点开始。
    const snapshots = new Map<string, FrameSnapshot>();
    nodes.forEach((node, id) => {
      if (!safeVisibleNodeIds.has(id)) return;
      const base = positions.get(id);
      if (!base) return;

      const morph = morphsRef.current.get(id);
      if (morph) {
        const t = morphEase(morph, now);
        snapshots.set(id, {
          x: lerp(morph.from.x, morph.to.x, t),
          y: lerp(morph.from.y, morph.to.y, t),
          width: lerp(morph.from.width, morph.to.width, t),
          height: lerp(morph.from.height, morph.to.height, t),
          label: t < 0.5 ? morph.from.label : morph.to.label
        });
      } else {
        const box = getNodeBox(node);
        snapshots.set(id, {
          x: base.x,
          y: base.y,
          width: box.width,
          height: box.height,
          label: node.label || ''
        });
      }
    });
    prevRenderedRef.current = snapshots;
  }, [nodeTransforms, positions, nodes, safeVisibleNodeIds, startMorphLoop]);

  const renderNode = useCallback((node: Node, pos: Position, isVisible: boolean) => {
    if (!node || !node.id || !pos) return null;

    const nodeType = node.type || 'concept';
    const style = NODE_STYLES[nodeType] || NODE_STYLES.concept;

    const isHighlighted = highlightedNodes.has(node.id);
    const animationState: NodeAnimationState | undefined = nodeAnimations.get(node.id);
    const animation = animationState?.type;
    const customStyle = node.style || {};

    const label = node.label || '';
    const morph = morphsRef.current.get(node.id);
    const morphProgress = morph ? morphEase(morph, morphNow) : 0;
    const baseBox = getNodeBox(node);
    const width = morph ? lerp(morph.from.width, morph.to.width, morphProgress) : baseBox.width;
    const height = morph ? lerp(morph.from.height, morph.to.height, morphProgress) : baseBox.height;

    const isMath = isMathNode(node);
    const isFigure = isFigureNodeType(nodeType);

    // 圆形节点跟着文字撑开，避免 label 溢出圆外；
    // 挂在坐标系上的点是"点 + 旁侧标签"：半径不随文字撑大（显式 size.radius 仍优先）
    const defaultRadius = node.coord?.on ? ANCHORED_POINT_RADIUS : DEFAULT_NODE_RADIUS;
    const anchoredPoint = Boolean(node.coord?.on) && style.shape === 'circle';
    const radius = Math.max(
      node.size?.radius || defaultRadius,
      width / 2,
      height / 2
    );

    const fill = customStyle.fill || style.fill;
    const stroke = customStyle.border || (isHighlighted ? '#FF8A65' : style.stroke);
    const strokeWidth = isHighlighted ? 3 : style.strokeWidth;
    const baseOpacity = customStyle.opacity ?? 1;
    // 缩得太小时进入聚焦态：只有本步真的有高亮目标时才压暗其余节点，
    // 否则整张图都会变成灰蒙蒙的一片
    const dimmed = focusMode && highlightedNodes.size > 0 && !isHighlighted && !animation;
    const opacity = isVisible ? baseOpacity * (dimmed ? 0.18 : 1) : 0;
    const textColor = customStyle.color || '#5D4037';

    const className = [
      'node-group',
      animation ? `anim-${animation}` : '',
      isHighlighted ? 'is-highlighted' : ''
    ].filter(Boolean).join(' ');

    const groupStyle: React.CSSProperties | undefined = animationState
      ? {
        animationDuration: `${animationState.duration || NODE_ANIMATION_DURATION}ms`,
        animationTimingFunction: rateToCssTiming(
          animationState.rate || defaultEntranceRate(animationState.type)
        )
      }
      : undefined;

    // 正方形的位置由坐标系里的两个角点决定，不是普通节点盒
    if (node.type === 'square') {
      const rect = squareRects.get(node.id);
      if (!rect) return null;

      return (
        <g key={node.id} className={className} style={groupStyle}>
          <rect
            x={rect.x}
            y={rect.y}
            width={rect.width}
            height={rect.height}
            rx={3}
            fill={fill}
            fillOpacity={0.45}
            stroke={stroke}
            strokeWidth={strokeWidth}
            opacity={opacity}
            className="node-shape"
          />
          {label && (
            <text
              x={rect.x + rect.width / 2}
              y={rect.y + rect.height / 2}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={style.fontSize}
              fontWeight={style.fontWeight}
              fill={textColor}
              opacity={opacity}
            >
              {label}
            </text>
          )}
        </g>
      );
    }

    // 多边形：顶点由坐标系映射得到，画闭合路径（斜边上的正方形/三角形走这里）
    if (node.type === 'polygon') {
      const points = polygonPoints.get(node.id);
      if (!points || points.length < 3) return null;
      const ptsStr = points.map((p) => `${p.x},${p.y}`).join(' ');
      const center = polygonCentroid(points);

      return (
        <g key={node.id} className={className} style={groupStyle}>
          <polygon
            points={ptsStr}
            fill={fill}
            fillOpacity={0.4}
            stroke={stroke}
            strokeWidth={strokeWidth}
            opacity={opacity}
            className="node-shape"
          />
          {label && (
            <text
              x={center.x}
              y={center.y}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={style.fontSize}
              fontWeight={style.fontWeight}
              fill={textColor}
              opacity={opacity}
            >
              {label}
            </text>
          )}
        </g>
      );
    }

    if (isFigure) {
      return (
        <g key={node.id} className={className} style={groupStyle}>
          <NodeFigure
            node={node}
            cx={pos.x}
            cy={pos.y}
            width={width}
            height={height}
            opacity={opacity}
            stroke={stroke}
            textColor={textColor}
            highlighted={isHighlighted}
          />
        </g>
      );
    }

    const shapeProps = {
      fill,
      stroke,
      strokeWidth,
      opacity,
      className: 'node-shape'
    };

    /** 文字层：数学公式按 run 排上下标，普通文字按折行结果排 */
    const renderLabel = (text: string, textOpacity: number, key: string) => {
      if (!text || textOpacity <= 0.01) return null;

      if (isMath) {
        const fontSize = getMathFontSize(node);
        const runs = parseMathRuns(text);
        let shift = 0;

        return (
          <text
            key={key}
            x={anchoredPoint ? pos.x + radius + 4 : pos.x}
            y={pos.y + fontSize * 0.2}
            textAnchor={anchoredPoint ? 'start' : 'middle'}
            fontSize={fontSize}
            fontWeight={isHighlighted ? 'bold' : style.fontWeight}
            fontFamily={style.fontFamily}
            fill={textColor}
            opacity={textOpacity}
          >
            {runs.map((run, index) => {
              const target = run.script === 'sup'
                ? MATH_SUP_SHIFT * fontSize
                : run.script === 'sub'
                  ? MATH_SUB_SHIFT * fontSize
                  : 0;
              const dy = target - shift;
              shift = target;

              return (
                <tspan
                  key={index}
                  dy={dy}
                  fontSize={run.script === 'base' ? fontSize : fontSize * MATH_SCRIPT_SCALE}
                >
                  {run.text}
                </tspan>
              );
            })}
          </text>
        );
      }

      const lines = wrapLabel(text, style.fontSize);
      if (lines.length === 0) return null;

      const lineHeight = style.fontSize * NODE_LINE_HEIGHT_RATIO;
      // 与 getNodeLabelBounds 同口径：普通节点文字块中心 = pos.y + fontSize / 3；
      // 锚定点文字画在点右侧、垂直居中于点
      const centerY = anchoredPoint ? pos.y : pos.y + style.fontSize / 3;
      const firstLineY = centerY - ((lines.length - 1) * lineHeight) / 2;

      return (
        <text
          key={key}
          x={anchoredPoint ? pos.x + radius + 4 : pos.x}
          textAnchor={anchoredPoint ? 'start' : 'middle'}
          fontSize={style.fontSize}
          fontWeight={isHighlighted ? 'bold' : style.fontWeight}
          fontFamily={style.fontFamily}
          fill={textColor}
          opacity={textOpacity}
          style={{ transition: 'opacity 0.3s ease' }}
        >
          {lines.map((line, index) => (
            <tspan
              key={index}
              x={pos.x}
              y={firstLineY + index * lineHeight}
              dominantBaseline="central"
            >
              {line}
            </tspan>
          ))}
        </text>
      );
    };

    // 变形时文字交叉淡入淡出：旧文字退场、新文字进场，观感是"同一块东西在变"
    const labelLayers = morph && morph.from.label !== morph.to.label && !isMath
      ? [
        renderLabel(morph.from.label, opacity * (1 - morphProgress), 'label-old'),
        renderLabel(label, opacity * morphProgress, 'label-new')
      ]
      : [renderLabel(label, opacity, 'label-main')];

    return (
      <g key={node.id} className={className} style={groupStyle}>
        {style.shape === 'circle' ? (
          <circle cx={pos.x} cy={pos.y} r={radius} {...shapeProps} />
        ) : style.shape === 'diamond' ? (
          <polygon
            points={`${pos.x},${pos.y - height/2} ${pos.x + width/2},${pos.y} ${pos.x},${pos.y + height/2} ${pos.x - width/2},${pos.y}`}
            {...shapeProps}
          />
        ) : (
          <rect
            x={pos.x - width / 2}
            y={pos.y - height / 2}
            width={width}
            height={height}
            rx={Math.min(14, height / 2)}
            {...shapeProps}
          />
        )}

        {labelLayers}
      </g>
    );
  }, [highlightedNodes, nodeAnimations, focusMode, morphNow, squareRects, polygonPoints]);

  const renderTimelineEvent = useCallback((event: TimelineEvent) => {
    if (!event || !event.from || !event.to) return null;

    const fromPos = renderPositions.get(event.from);
    const toPos = renderPositions.get(event.to);

    if (!fromPos || !toPos) return null;

    const anim = timelineAnimations.get(event.id);
    const progress = anim?.progress || 0;

    const currentX = fromPos.x + (toPos.x - fromPos.x) * progress;
    const currentY = fromPos.y + (toPos.y - fromPos.y) * progress;

    const labelX = fromPos.x + (toPos.x - fromPos.x) * 0.5;
    const labelY = fromPos.y + (toPos.y - fromPos.y) * 0.5 - 15;

    const isForward = event.direction !== 'backward';

    return (
      <g key={`timeline-${event.id}`} className="timeline-event">
        <line
          x1={fromPos.x}
          y1={fromPos.y}
          x2={toPos.x}
          y2={toPos.y}
          stroke={event.color || '#F48FB1'}
          strokeWidth={2}
          strokeDasharray="6,4"
          opacity={0.5}
        />
        <circle
          cx={currentX}
          cy={currentY}
          r={12}
          fill={event.color || '#F48FB1'}
          stroke="#EC407A"
          strokeWidth={2}
        />
        <text
          x={currentX}
          y={currentY + 4}
          textAnchor="middle"
          fontSize={10}
          fontWeight="bold"
          fill="#ffffff"
        >
          {isForward ? '→' : '←'}
        </text>
        {event.label && (
          <text
            x={labelX}
            y={labelY}
            textAnchor="middle"
            fontSize={11}
            fontWeight="bold"
            fill={event.color || '#F48FB1'}
          >
            {event.label}
          </text>
        )}
      </g>
    );
  }, [renderPositions, timelineAnimations]);

  const renderEdge = useCallback((edge: Edge, isVisible: boolean, drawKey: number, labelPlacement?: Placement) => {
    if (!edge || !edge.from || !edge.to) return null;

    const fromPos = renderPositions.get(edge.from);
    const toPos = renderPositions.get(edge.to);

    if (!fromPos || !toPos) return null;

    const edgeKey = `${edge.from}-${edge.to}`;
    const isHighlighted = highlightedEdges.has(edgeKey);
    const edgeStyle = edge.style || {};
    const stroke = edgeStyle.color || (isHighlighted ? '#FF8A65' : '#A1887F');
    const strokeWidth = edgeStyle.width || (isHighlighted ? 3 : 2);
    const opacity = isVisible ? 1 : 0;

    let pathD = '';
    if (edge.type === 'curve') {
      const ctrl = getCurveControlPoint(fromPos, toPos);
      pathD = `M ${fromPos.x} ${fromPos.y} Q ${ctrl.x} ${ctrl.y} ${toPos.x} ${toPos.y}`;
    } else {
      pathD = `M ${fromPos.x} ${fromPos.y} L ${toPos.x} ${toPos.y}`;
    }

    const hasArrow = edge.type === 'arrow' || edge.type === undefined;
    const length = Math.hypot(toPos.x - fromPos.x, toPos.y - fromPos.y);

    return (
      <g key={edgeKey} className="edge-group">
        <AnimatedEdgePath
          d={pathD}
          length={length}
          stroke={stroke}
          strokeWidth={strokeWidth}
          dashed={edgeStyle.dashed === true}
          visible={isVisible}
          highlighted={isHighlighted}
          drawKey={drawKey}
          hasArrow={hasArrow}
        />
        {edge.label && labelPlacement && (
          <text
            x={labelPlacement.x}
            y={labelPlacement.y - EDGE_LABEL_Y_OFFSET}
            textAnchor="middle"
            fontSize={12}
            fill={stroke}
            fontWeight="500"
            opacity={opacity}
            paintOrder="stroke"
            stroke="#FFFFFF"
            strokeWidth={4}
            strokeLinejoin="round"
            style={{ transition: 'opacity 0.3s ease' }}
          >
            {edge.label}
          </text>
        )}
      </g>
    );
  }, [renderPositions, highlightedEdges]);

  // 边 label 需要避开「当前屏上可见」的节点文字，也必须互相避让
  const visibleNodeBounds = useMemo(() => {
    const bounds: LabelBounds[] = [];
    if (!nodes) return bounds;

    safeVisibleNodeIds.forEach((id) => {
      const node = nodes.get(id);
      // 坐标系/数轴只是网格与刻度，边标签压在上面是正常的，不进避让列表
      if (node?.type === 'axes' || node?.type === 'numberLine') return;
      const pos = renderPositions.get(id);
      if (node && pos) bounds.push(getNodeLabelBounds(node, pos));
    });

    return bounds;
  }, [nodes, renderPositions, safeVisibleNodeIds]);

  // 按边的出现顺序依次摆位，后摆的标签把先摆的当作障碍
  const edgeLabelPlacements = useMemo(() => {
    const placements = new WeakMap<Edge, Placement>();
    const obstacles = [...visibleNodeBounds];

    safeEdges.forEach((edge) => {
      if (!safeVisibleEdgeIds.has(`${edge.from}-${edge.to}`)) return;
      if (!edge.label) return;

      const fromPos = renderPositions.get(edge.from);
      const toPos = renderPositions.get(edge.to);
      if (!fromPos || !toPos) return;

      const placement = placeEdgeLabel(edge.label, fromPos, toPos, obstacles, undefined, undefined, edge.type);
      if (!placement) return;

      obstacles.push(placement.bounds);
      placements.set(edge, placement);
    });

    return placements;
  }, [safeEdges, safeVisibleEdgeIds, renderPositions, visibleNodeBounds]);

  // 新出现的边分配一个递增的 drawKey，触发一次"笔迹生长"动画
  const edgeDrawKeys = useMemo(() => {
    const prev = prevVisibleEdgeIdsRef.current;
    const versions = edgeDrawVersionsRef.current;
    const result = new Map<string, number>();

    safeVisibleEdgeIds.forEach((key) => {
      if (!prev.has(key)) {
        versions.set(key, (versions.get(key) ?? 0) + 1);
      }
      result.set(key, versions.get(key) ?? 0);
    });

    prevVisibleEdgeIdsRef.current = safeVisibleEdgeIds;
    return result;
  }, [safeVisibleEdgeIds]);

  // 镜头跟随：每进入新步骤，把该步的元素抬到视野中央并放大到可读比例
  const focusedRef = useRef<{
    step: number; cx: number; cy: number; w: number; h: number; vw: number; vh: number;
  } | null>(null);
  /** 镜头当前是否停留在某个步骤的局部特写上 */
  const focusedStepRef = useRef(false);
  useEffect(() => {
    focusedRef.current = null;
    focusedStepRef.current = false;
  }, [dsl]);

  useEffect(() => {
    if (!dsl || currentStep < 0) return;

    const stepDef = dsl.steps?.[currentStep];
    const ids = new Set<string>(highlightedNodes);
    stepDef?.add?.forEach(node => {
      if (node?.id) ids.add(node.id);
    });
    const animateTarget = stepDef?.animate?.target;
    if (animateTarget) ids.add(animateTarget);

    // 只连边、只高亮边的步骤，跟到这条边的两端
    if (ids.size === 0) {
      stepDef?.connect?.forEach(edge => {
        if (edge?.from) ids.add(edge.from);
        if (edge?.to) ids.add(edge.to);
      });
    }
    // 纯删除类步骤没有目标节点，退回看当前全图
    if (ids.size === 0) {
      visibleNodeIds.forEach(id => ids.add(id));
    }

    // 镜头不能只框住点本身：挂在坐标系上的点要连坐标系一起框，
    // 反之讲坐标系时也要把它上面的点带上，否则"在原点"会被裁到画面外
    Array.from(ids).forEach(id => {
      const node = nodes.get(id);
      const owner = node?.coord?.on;
      if (owner) ids.add(owner);
      nodes.forEach(child => {
        if (child.coord?.on === id) ids.add(child.id);
      });
    });

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    ids.forEach(id => {
      const pos = positions.get(id);
      if (!pos) return;
      // 按节点盒子的实际占位算范围，否则镜头贴边时节点会被裁掉一半
      const node = nodes.get(id);
      const box = node ? getNodeBox(node) : { width: 0, height: 0 };
      minX = Math.min(minX, pos.x - box.width / 2);
      minY = Math.min(minY, pos.y - box.height / 2);
      maxX = Math.max(maxX, pos.x + box.width / 2);
      maxY = Math.max(maxY, pos.y + box.height / 2);
    });
    if (!Number.isFinite(minX)) return;

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const w = maxX - minX;
    const h = maxY - minY;

    // 手机端铺满比例本来就小，必须跟随；桌面端只跟"小范围"的步骤，整图讲解保持全景
    const followRequired = fitScale < FOCUS_SCALE_THRESHOLD;
    const stepIsSmall = w <= CANVAS_WIDTH * CAMERA_COVERAGE_LIMIT
      && h <= CANVAS_HEIGHT * CAMERA_COVERAGE_LIMIT;
    if (!followRequired && !stepIsSmall) {
      // 这一步铺得很满：镜头回落全景，不要停在上一步的放大状态
      if (focusedStepRef.current) {
        focusedStepRef.current = false;
        focusedRef.current = null;
        fitToView();
      }
      return;
    }

    // 布局可能在本步内继续变化（流式补充节点）或容器尺寸变化，范围变了就重新跟一次
    const prev = focusedRef.current;
    if (prev && prev.step === currentStep
      && Math.abs(prev.cx - cx) < 24 && Math.abs(prev.cy - cy) < 24
      && Math.abs(prev.w - w) < 24 && Math.abs(prev.h - h) < 24
      && Math.abs(prev.vw - viewSize.width) < 24 && Math.abs(prev.vh - viewSize.height) < 24) {
      return;
    }

    if (focusContent(cx, cy, w, h)) {
      focusedStepRef.current = true;
      focusedRef.current = {
        step: currentStep, cx, cy, w, h,
        vw: viewSize.width, vh: viewSize.height
      };
    }
  }, [fitScale, dsl, currentStep, highlightedNodes, visibleNodeIds, positions, nodes, viewSize, focusContent, fitToView]);

  /** 重置回全图，并让镜头在下一轮步骤变化时重新跟上 */
  const handleResetViewport = useCallback(() => {
    focusedRef.current = null;
    resetViewport();
  }, [resetViewport]);

  const svgTransform = `translate(${viewport.offsetX}, ${viewport.offsetY}) scale(${viewport.scale})`;

  const hasSteps = dsl && dsl.steps && dsl.steps.length > 0;

  return (
    <div
      className="svg-container"
      ref={containerRef}
      style={{ touchAction: 'none' }}
    >
      {currentText && (
        <div className="step-text">
          {currentText}
        </div>
      )}

      <div className="canvas-controls-float">
        <button onClick={zoomOut} className="canvas-control-btn" title="缩小">
          −
        </button>
        <span className="zoom-level">{Math.round(viewport.scale * 100)}%</span>
        <button onClick={zoomIn} className="canvas-control-btn" title="放大">
          +
        </button>
        <button onClick={handleResetViewport} className="canvas-control-btn" title="重置">
          ⟲
        </button>
      </div>

      <svg
        width="100%"
        height="100%"
        style={{ flex: 1, background: 'transparent' }}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <defs>
          <marker
            id="arrowhead"
            markerWidth="10"
            markerHeight="7"
            refX="9"
            refY="3.5"
            orient="auto"
          >
            <polygon points="0 0, 10 3.5, 0 7" fill="#A1887F" />
          </marker>
          <marker
            id="arrowhead-highlighted"
            markerWidth="10"
            markerHeight="7"
            refX="9"
            refY="3.5"
            orient="auto"
          >
            <polygon points="0 0, 10 3.5, 0 7" fill="#FF8A65" />
          </marker>
          <pattern id="canvas-dots" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#D9DDE6" />
          </pattern>
        </defs>

        <g transform={svgTransform}>
          {/* 画布网格：跟着缩放一起放大，让"无限画布"有落笔的参照 */}
          <rect
            x={0}
            y={0}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            fill="url(#canvas-dots)"
            pointerEvents="none"
          />
          {safeEdges.map(edge => renderEdge(
            edge,
            safeVisibleEdgeIds.has(`${edge.from}-${edge.to}`),
            edgeDrawKeys.get(`${edge.from}-${edge.to}`) ?? 0,
            edgeLabelPlacements.get(edge)
          ))}
          {activeTimelineEvents.map(event => renderTimelineEvent(event))}
          {safeNodes.map(node => {
            const pos = renderPositions.get(node.id);
            return pos ? renderNode(node, pos, safeVisibleNodeIds.has(node.id)) : null;
          })}
        </g>
      </svg>

      {hasSteps && (
        <div className="step-indicators">
          <button
            className="step-nav-btn step-nav-btn--prev"
            onClick={onPrevStep}
            disabled={currentStep <= 0}
            title="上一步"
          >
            ‹
          </button>
          <div className="step-dots">
            {dsl.steps.map((step, index) => (
              <div
                key={index}
                className={`step-dot ${index <= currentStep ? 'active' : ''}`}
                title={step.text}
              />
            ))}
          </div>
          <button
            className="step-nav-btn step-nav-btn--next"
            onClick={onNextStep}
            disabled={currentStep >= dsl.steps.length - 1}
            title="下一步"
          >
            ›
          </button>
        </div>
      )}
    </div>
  );
};

export const GraphCanvas = memo(GraphCanvasComponent);
