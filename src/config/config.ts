/**
 * PChat 配置文件
 * 集中管理所有硬编码值，便于维护和调整
 */

// ==================== 画布配置 ====================
export const CANVAS_WIDTH = 800;
export const CANVAS_HEIGHT = 500;

// ==================== 动画配置 ====================
// 时间线动画总时长 (毫秒)
export const TIMELINE_DURATION = 800;

// 节点动画时长 (毫秒)
export const NODE_ANIMATION_DURATION = 500;

// 节点原地变形的默认时长 (毫秒)
export const TRANSFORM_DURATION = 600;

// 同一步内多个节点依次入场的间隔 (毫秒)
export const ADD_STAGGER_DELAY = 200;

// 步骤之间的基础间隔 (毫秒)
export const STEP_BASE_INTERVAL = 500;

// TTS 开始播放后延迟动画的时间 (毫秒)
export const TTS_ANIMATION_DELAY = 500;

// 步骤完成的最小等待时间 (毫秒)
export const STEP_MIN_DURATION = 800;

// 时间线事件触发间隔 (毫秒)
export const TIMELINE_EVENT_DELAY = 300;

// 打字机效果配置
export const TYPING_BASE_DELAY = 50;    // 首次字符延迟 (毫秒)
export const TYPING_PER_CHAR_DELAY = 40; // 每个字符之间延迟 (毫秒)

// ==================== 标注配置 ====================
// 标注默认偏移
export const ANNOTATION_OFFSET = 40;

// 角度标注偏移
export const ANGLE_ANNOTATION_OFFSET = 80;

// ==================== 节点尺寸配置（基于行业标准） ====================
// 节点内边距（参考 Mermaid 标准：15px）
export const NODE_PADDING = 12;

// 宽度限制
export const NODE_MIN_WIDTH = 50;
export const NODE_MAX_WIDTH = 250;

// 高度限制
export const NODE_MIN_HEIGHT = 36;
export const NODE_MAX_HEIGHT = 100;
export const NODE_DEFAULT_HEIGHT = 50;

// 行高比例
export const NODE_LINE_HEIGHT_RATIO = 1.4;

// 字符宽度比例（估算）
export const NODE_CHAR_WIDTH_CHINESE = 1.0;  // 中文字符 = 1.0 × fontSize
export const NODE_CHAR_WIDTH_ENGLISH = 0.6;  // 英文字符 = 0.6 × fontSize

// 圆形节点
export const DEFAULT_NODE_RADIUS = 20;
// 挂在坐标系/数轴上的点是"刻度标记"，不是独立大节点，用更小的半径（直径约 1 个网格单位）
export const ANCHORED_POINT_RADIUS = 10;

// ==================== 布局优化器配置 ====================
export const LAYOUT_OPTIMIZER_ENABLED = true;
export const LAYOUT_NODE_BOUNDARY_PADDING = 24;
export const LAYOUT_MAX_ITERATIONS = 50;
/** 两个节点矩形之间至少要留出的空隙 */
export const LAYOUT_MIN_HORIZONTAL_GAP = 20;
export const LAYOUT_MIN_VERTICAL_GAP = 12;
