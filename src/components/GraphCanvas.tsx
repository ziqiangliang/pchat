import React, { useMemo, memo, useCallback, useEffect, useRef, useState } from 'react';
import { Node, Edge, Position, DSL, AnimationType, TimelineEvent, NODE_STYLES } from '../types';
import {
  CANVAS_WIDTH,
  CANVAS_HEIGHT,
  NODE_LINE_HEIGHT_RATIO,
  ANNOTATION_OFFSET,
  DEFAULT_NODE_RADIUS
} from '../config';
import {
  getNodeBox,
  getNodeLabelBounds,
  getCurveControlPoint,
  placeEdgeLabel,
  wrapLabel,
  EDGE_LABEL_Y_OFFSET,
  type LabelBounds,
  type EdgeLabelPlacement as Placement
} from '../utils/nodeLabelMetrics';
import { layoutOptimizer, buildNodeVisibility } from '../engines/layoutOptimizer';
import { useCanvasGesture } from '../hooks/useCanvasGesture';

/** 低于该缩放比例时进入聚焦态 */
const FOCUS_SCALE_THRESHOLD = 0.72;
/** 桌面端镜头跟随只对"小范围"的步骤生效，整图讲解保持全景 */
const CAMERA_COVERAGE_LIMIT = 0.62;
/** 边笔迹动画时长：按边长伸缩，短边快、长边慢 */
const EDGE_DRAW_MIN_MS = 320;
const EDGE_DRAW_MAX_MS = 720;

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
  nodeAnimations: Map<string, AnimationType>;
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

  const positions = useMemo(() => {
    const allNodes = nodes ? Array.from(nodes.values()) : [];
    const posMap = new Map<string, Position>();

    if (!Array.isArray(allNodes)) {
      return posMap;
    }

    if (allNodes.length === 0) {
      return posMap;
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

    const optimizedPositions = layoutOptimizer.optimize(processedNodes, edges, nodeVisibility);
    
    optimizedPositions.forEach((pos, id) => {
      posMap.set(id, pos);
    });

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

    return posMap;
  }, [nodesKey, edgesKey, nodes, edges, nodeVisibility]);

  const renderNode = useCallback((node: Node, pos: Position, isVisible: boolean) => {
    if (!node || !node.id || !pos) return null;

    const nodeType = node.type || 'concept';
    const style = NODE_STYLES[nodeType] || NODE_STYLES.concept;

    const isHighlighted = highlightedNodes.has(node.id);
    const animation = nodeAnimations.get(node.id);
    const customStyle = node.style || {};

    const label = node.label || '';
    const { width, height } = getNodeBox(node);
    // 圆形节点跟着文字撑开，避免 label 溢出圆外
    const radius = Math.max(
      node.size?.radius || DEFAULT_NODE_RADIUS,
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

    const lines = wrapLabel(label, style.fontSize);
    const lineHeight = style.fontSize * NODE_LINE_HEIGHT_RATIO;
    // 与 getNodeLabelBounds 同口径：文字块中心 = pos.y + fontSize / 3
    const centerY = pos.y + style.fontSize / 3;
    const firstLineY = centerY - ((lines.length - 1) * lineHeight) / 2;

    const className = [
      'node-group',
      animation ? `anim-${animation}` : '',
      isHighlighted ? 'is-highlighted' : ''
    ].filter(Boolean).join(' ');

    const shapeProps = {
      fill,
      stroke,
      strokeWidth,
      opacity,
      className: 'node-shape'
    };

    return (
      <g key={node.id} className={className}>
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

        {lines.length > 0 && (
          <text
            x={pos.x}
            textAnchor="middle"
            fontSize={style.fontSize}
            fontWeight={isHighlighted ? 'bold' : style.fontWeight}
            fill={customStyle.color || '#5D4037'}
            opacity={opacity}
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
        )}
      </g>
    );
  }, [highlightedNodes, nodeAnimations, focusMode]);

  const renderTimelineEvent = useCallback((event: TimelineEvent) => {
    if (!event || !event.from || !event.to) return null;

    const fromPos = positions.get(event.from);
    const toPos = positions.get(event.to);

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
  }, [positions, timelineAnimations]);

  const renderEdge = useCallback((edge: Edge, isVisible: boolean, drawKey: number, labelPlacement?: Placement) => {
    if (!edge || !edge.from || !edge.to) return null;

    const fromPos = positions.get(edge.from);
    const toPos = positions.get(edge.to);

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
  }, [positions, highlightedEdges]);

  const safeEdges = Array.isArray(edges) ? edges : [];
  const safeNodes = nodes ? Array.from(nodes.values()) : [];
  const safeVisibleNodeIds = visibleNodeIds instanceof Set ? visibleNodeIds : new Set<string>();
  const safeVisibleEdgeIds = visibleEdgeIds instanceof Set ? visibleEdgeIds : new Set<string>();

  // 边 label 需要避开「当前屏上可见」的节点文字，也必须互相避让
  const visibleNodeBounds = useMemo(() => {
    const bounds: LabelBounds[] = [];
    if (!nodes) return bounds;

    safeVisibleNodeIds.forEach((id) => {
      const node = nodes.get(id);
      const pos = positions.get(id);
      if (node && pos) bounds.push(getNodeLabelBounds(node, pos));
    });

    return bounds;
  }, [nodes, positions, safeVisibleNodeIds]);

  // 按边的出现顺序依次摆位，后摆的标签把先摆的当作障碍
  const edgeLabelPlacements = useMemo(() => {
    const placements = new WeakMap<Edge, Placement>();
    const obstacles = [...visibleNodeBounds];

    safeEdges.forEach((edge) => {
      if (!safeVisibleEdgeIds.has(`${edge.from}-${edge.to}`)) return;
      if (!edge.label) return;

      const fromPos = positions.get(edge.from);
      const toPos = positions.get(edge.to);
      if (!fromPos || !toPos) return;

      const placement = placeEdgeLabel(edge.label, fromPos, toPos, obstacles, undefined, undefined, edge.type);
      if (!placement) return;

      obstacles.push(placement.bounds);
      placements.set(edge, placement);
    });

    return placements;
  }, [safeEdges, safeVisibleEdgeIds, positions, visibleNodeBounds]);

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
            const pos = positions.get(node.id);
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
