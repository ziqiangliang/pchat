import { useState, useRef, useCallback, useEffect } from 'react';
import { easeByRate } from '../utils/animationRate';

interface ViewportState {
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface CanvasSize {
  width: number;
  height: number;
}

interface UseCanvasGestureReturn {
  viewport: ViewportState;
  canvasSize: CanvasSize;
  /** 宽度优先铺满时的比例，小于 1 说明画布被缩小了 */
  fitScale: number;
  /** 画布容器的实际尺寸，容器变化时需要重新对焦 */
  viewSize: { width: number; height: number };
  containerRef: React.RefObject<HTMLDivElement>;
  handleWheel: (e: React.WheelEvent) => void;
  handleTouchStart: (e: React.TouchEvent) => void;
  handleTouchMove: (e: React.TouchEvent) => void;
  handleTouchEnd: () => void;
  resetViewport: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  /** 把画布坐标系中的一块区域抬到视野中央，返回是否成功落位 */
  focusContent: (cx: number, cy: number, boxWidth: number, boxHeight: number) => boolean;
  /** 镜头回落全景（用户手动调过视图时不生效） */
  fitToView: () => void;
}

const MIN_SCALE = 0.6;
const MAX_SCALE = 2.5;
const ZOOM_STEP = 0.1;
/** 双指松开后吸附到的档位 */
const SNAP_SCALES = [0.6, 1, 1.8, 2.5];
/** 平移边界外允许的惯性余量 */
const OVERSCROLL = 32;
/** 镜头跟随的缩放边界与过渡时长 */
const FOCUS_MIN_SCALE = 0.6;
const FOCUS_MAX_SCALE = 1.3;
const CAMERA_MS = 420;
/** 底部字幕与悬浮控件占用的高度，镜头居中时避开 */
const BOTTOM_RESERVED = 76;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DISTANCE = 24;
const TAP_DISTANCE = 8;
const DOUBLE_TAP_SCALE = 1.8;

export function useCanvasGesture(
  baseWidth: number = 800,
  baseHeight: number = 500
): UseCanvasGestureReturn {
  const [viewport, setViewport] = useState<ViewportState>({
    scale: 1,
    offsetX: 0,
    offsetY: 0
  });

  const [canvasSize, setCanvasSize] = useState<CanvasSize>({
    width: baseWidth,
    height: baseHeight
  });

  const [fitScale, setFitScale] = useState(1);
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 });

  const containerRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchDistanceRef = useRef<number>(0);
  const initialViewportRef = useRef<ViewportState | null>(null);
  const movedRef = useRef(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  /** 用户是否手动调整过视图；调整过就不再自动适配、也不再跟随镜头 */
  const adjustedRef = useRef(false);
  /** 镜头已经主动定位过，容器尺寸变化时不要把它重置回铺满状态 */
  const cameraActiveRef = useRef(false);
  const cameraFrameRef = useRef<number | null>(null);
  /** 补间起点需要拿到最新的 viewport，避免闭包里的旧值 */
  const viewportRef = useRef<ViewportState>(viewport);
  viewportRef.current = viewport;

  /** 停掉正在跑的镜头补间 */
  const stopCameraAnimation = useCallback(() => {
    if (cameraFrameRef.current !== null) {
      cancelAnimationFrame(cameraFrameRef.current);
      cameraFrameRef.current = null;
    }
  }, []);

  useEffect(() => stopCameraAnimation, [stopCameraAnimation]);

  /** 补间到目标视图，让镜头是"移过去"而不是瞬移 */
  const animateTo = useCallback((target: ViewportState) => {
    stopCameraAnimation();
    const from = viewportRef.current;
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / CAMERA_MS);
      // 镜头用 smooth（Manim 的 rate_func=smooth），先加速后减速，不要线性硬切
      const eased = easeByRate(t, 'smooth');
      setViewport({
        scale: from.scale + (target.scale - from.scale) * eased,
        offsetX: from.offsetX + (target.offsetX - from.offsetX) * eased,
        offsetY: from.offsetY + (target.offsetY - from.offsetY) * eased
      });
      cameraFrameRef.current = t < 1 ? requestAnimationFrame(tick) : null;
    };

    cameraFrameRef.current = requestAnimationFrame(tick);
  }, [stopCameraAnimation]);

  /** 限制平移范围：内容比视口大时贴边，比视口小时以居中为基准小幅摆动 */
  const clampOffsets = useCallback((state: ViewportState): ViewportState => {
    const rect = containerRef.current?.getBoundingClientRect();
    const viewW = rect && rect.width > 0 ? rect.width : baseWidth;
    const viewH = rect && rect.height > 0 ? rect.height : baseHeight;

    const bounds = (view: number, content: number) => {
      if (content >= view) {
        return { min: view - content - OVERSCROLL, max: OVERSCROLL };
      }
      const centered = (view - content) / 2;
      return { min: centered - OVERSCROLL, max: centered + OVERSCROLL };
    };

    const bx = bounds(viewW, baseWidth * state.scale);
    const by = bounds(viewH, baseHeight * state.scale);

    return {
      scale: state.scale,
      offsetX: Math.max(bx.min, Math.min(state.offsetX, bx.max)),
      offsetY: Math.max(by.min, Math.min(state.offsetY, by.max))
    };
  }, [baseWidth, baseHeight]);

  /** 以某个容器内坐标为中心缩放 */
  const scaleAround = useCallback((
    targetScale: number,
    anchorX: number,
    anchorY: number,
    from: ViewportState
  ): ViewportState => {
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, targetScale));
    const ratio = scale / from.scale;
    return clampOffsets({
      scale,
      offsetX: anchorX - (anchorX - from.offsetX) * ratio,
      offsetY: anchorY - (anchorY - from.offsetY) * ratio
    });
  }, [clampOffsets]);

  useEffect(() => {
    const updateSize = () => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      setCanvasSize({ width: baseWidth, height: baseHeight });

      // 宽度优先适配：不再从可用高度里扣固定像素
      const nextFit = Math.min(rect.width / baseWidth, 1);
      setFitScale(nextFit);
      setViewSize({ width: rect.width, height: rect.height });

      // 镜头已经定位过就不要抢回来
      if (!adjustedRef.current && !cameraActiveRef.current) {
        // 内容在容器内居中
        setViewport({
          scale: nextFit,
          offsetX: (rect.width - baseWidth * nextFit) / 2,
          offsetY: (rect.height - baseHeight * nextFit) / 2
        });
      }
    };

    updateSize();
    window.addEventListener('resize', updateSize);

    // 画布首次出现（例如生成完成后）容器尺寸会从 0 变成实际值，需要重新适配
    const observer = new ResizeObserver(updateSize);
    if (containerRef.current) observer.observe(containerRef.current);

    return () => {
      window.removeEventListener('resize', updateSize);
      observer.disconnect();
    };
  }, [baseWidth, baseHeight]);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    stopCameraAnimation();
    adjustedRef.current = true;
    const delta = e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
    setViewport(prev => scaleAround(
      prev.scale + delta,
      e.clientX - rect.left,
      e.clientY - rect.top,
      prev
    ));
  }, [scaleAround, stopCameraAnimation]);

  const getTouchDistance = (touches: React.TouchList): number => {
    if (touches.length < 2) return 0;
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  };

  const getTouchCenter = (touches: React.TouchList): { x: number; y: number } => {
    if (touches.length < 2) {
      return { x: touches[0].clientX, y: touches[0].clientY };
    }
    return {
      x: (touches[0].clientX + touches[1].clientX) / 2,
      y: (touches[0].clientY + touches[1].clientY) / 2
    };
  };

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    stopCameraAnimation();
    if (e.touches.length === 1) {
      const x = e.touches[0].clientX;
      const y = e.touches[0].clientY;
      const now = Date.now();
      const last = lastTapRef.current;

      // 双击：在 1x 与 1.8x 之间切换，以点击位置为锚点
      if (last && now - last.time < DOUBLE_TAP_MS
        && Math.abs(x - last.x) < DOUBLE_TAP_DISTANCE
        && Math.abs(y - last.y) < DOUBLE_TAP_DISTANCE) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          adjustedRef.current = true;
          setViewport(prev => {
            const target = prev.scale > 1.2 ? 1 : DOUBLE_TAP_SCALE;
            return scaleAround(target, x - rect.left, y - rect.top, prev);
          });
        }
        lastTapRef.current = null;
        return;
      }

      lastTapRef.current = { time: now, x, y };
      touchStartRef.current = { x, y };
      movedRef.current = false;
      initialViewportRef.current = { ...viewport };
    } else if (e.touches.length === 2) {
      lastTouchDistanceRef.current = getTouchDistance(e.touches);
      initialViewportRef.current = { ...viewport };
      lastTapRef.current = null;
    }
  }, [viewport, scaleAround, stopCameraAnimation]);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 1 && touchStartRef.current && initialViewportRef.current) {
      const dx = e.touches[0].clientX - touchStartRef.current.x;
      const dy = e.touches[0].clientY - touchStartRef.current.y;

      if (Math.abs(dx) > TAP_DISTANCE || Math.abs(dy) > TAP_DISTANCE) {
        movedRef.current = true;
      }
      if (!movedRef.current) return;

      adjustedRef.current = true;
      const base = initialViewportRef.current;
      setViewport(clampOffsets({
        scale: base.scale,
        offsetX: base.offsetX + dx,
        offsetY: base.offsetY + dy
      }));
    } else if (e.touches.length === 2 && initialViewportRef.current) {
      const currentDistance = getTouchDistance(e.touches);
      if (lastTouchDistanceRef.current > 0) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;

        adjustedRef.current = true;
        const center = getTouchCenter(e.touches);
        const scaleDelta = currentDistance / lastTouchDistanceRef.current;
        setViewport(scaleAround(
          initialViewportRef.current.scale * scaleDelta,
          center.x - rect.left,
          center.y - rect.top,
          initialViewportRef.current
        ));
      }
    }
  }, [clampOffsets, scaleAround]);

  const handleTouchEnd = useCallback(() => {
    const wasPinching = lastTouchDistanceRef.current > 0;
    touchStartRef.current = null;
    lastTouchDistanceRef.current = 0;
    initialViewportRef.current = null;

    // 双指结束后吸附到最近的档位
    if (wasPinching) {
      setViewport(prev => {
        const snapped = SNAP_SCALES.reduce((best, candidate) =>
          Math.abs(candidate - prev.scale) < Math.abs(best - prev.scale) ? candidate : best
        , SNAP_SCALES[0]);

        if (Math.abs(snapped - prev.scale) < 0.02) return prev;

        const rect = containerRef.current?.getBoundingClientRect();
        const anchorX = rect ? rect.width / 2 : 0;
        const anchorY = rect ? rect.height / 2 : 0;
        return scaleAround(snapped, anchorX, anchorY, prev);
      });
    }
  }, [scaleAround]);

  /**
   * 镜头跟随：把画布坐标系中以 (cx, cy) 为中心、尺寸为 boxWidth×boxHeight 的区域
   * 抬到视野中央，并按区域大小选一个文字可读的比例。
   */
  const focusContent = useCallback((
    cx: number,
    cy: number,
    boxWidth: number,
    boxHeight: number
  ): boolean => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return false;
    // 用户手动调过视图就不再抢镜头
    if (adjustedRef.current) return false;

    // 底部字幕会盖住画布，居中时按去掉字幕后的可用高度算
    const usableH = Math.max(160, rect.height - BOTTOM_RESERVED);
    const raw = Math.min(
      (rect.width - 56) / (boxWidth + 120),
      (usableH - 56) / (boxHeight + 120),
      FOCUS_MAX_SCALE
    );
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.max(FOCUS_MIN_SCALE, raw)));

    cameraActiveRef.current = true;
    animateTo(clampOffsets({
      scale,
      offsetX: rect.width / 2 - cx * scale,
      offsetY: usableH / 2 + 8 - cy * scale
    }));

    return true;
  }, [clampOffsets, animateTo]);

  /** 计算铺满视图 */
  const getFitViewport = useCallback((): ViewportState => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { scale: 1, offsetX: 0, offsetY: 0 };
    const nextFit = Math.min(rect.width / baseWidth, 1);
    return {
      scale: nextFit,
      offsetX: (rect.width - baseWidth * nextFit) / 2,
      offsetY: (rect.height - baseHeight * nextFit) / 2
    };
  }, [baseWidth, baseHeight]);

  /** 镜头回落全景：用户手动调过视图时不动 */
  const fitToView = useCallback(() => {
    if (adjustedRef.current) return;
    cameraActiveRef.current = false;
    animateTo(getFitViewport());
  }, [animateTo, getFitViewport]);

  const resetViewport = useCallback(() => {
    adjustedRef.current = false;
    cameraActiveRef.current = false;
    stopCameraAnimation();
    setViewport(getFitViewport());
  }, [getFitViewport, stopCameraAnimation]);

  const zoomIn = useCallback(() => {
    stopCameraAnimation();
    adjustedRef.current = true;
    const rect = containerRef.current?.getBoundingClientRect();
    const anchorX = rect ? rect.width / 2 : 0;
    const anchorY = rect ? rect.height / 2 : 0;
    setViewport(prev => scaleAround(prev.scale + ZOOM_STEP, anchorX, anchorY, prev));
  }, [scaleAround, stopCameraAnimation]);

  const zoomOut = useCallback(() => {
    stopCameraAnimation();
    adjustedRef.current = true;
    const rect = containerRef.current?.getBoundingClientRect();
    const anchorX = rect ? rect.width / 2 : 0;
    const anchorY = rect ? rect.height / 2 : 0;
    setViewport(prev => scaleAround(prev.scale - ZOOM_STEP, anchorX, anchorY, prev));
  }, [scaleAround, stopCameraAnimation]);

  return {
    viewport,
    canvasSize,
    fitScale,
    viewSize,
    containerRef,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    resetViewport,
    zoomIn,
    zoomOut,
    focusContent,
    fitToView
  };
}
