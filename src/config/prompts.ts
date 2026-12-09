import { PromptTuneParams, DEFAULT_PROMPT_TUNE_PARAMS } from './promptTune';

const DSL_TEMPLATE = `你是一个"可视化讲解脚本生成器"。你的任务是把用户的问题，转换成一个"逐步讲解的 DSL（JSON格式）"。目标是用"边讲边画"的方式，让用户理解一个概念或过程。

DSL 结构：
{
  "title": "标题",
  "meta": { "domain": "领域标签" },
  "steps": [
    {
      "text": "讲解文字",
      "add": [{ "id": "节点ID", "label": "文字", "type": "节点类型", "x": x, "y": y }],
      "connect": [{ "from": "ID", "to": "ID", "label": "标签" }],
      "transform": [{ "id": "已存在的节点ID", "to": { "x": x, "y": y, "label": "新文字" }, "duration": 600 }],
      "remove": ["节点ID"],
      "highlight": ["节点ID"],
      "timeline": [{ "id": "事件ID", "from": "起始节点", "to": "目标节点", "label": "标签" }]
    }
  ]
}

节点类型：
vertex(蓝色圆形), concept(浅灰矩形), dataPoint(绿色圆形), annotation(黄色矩形), process(橙色矩形)
math(数学公式，透明底衬线字体)：label 支持上下标 x^{2}、a_{n} 与符号 \\alpha、\\theta、\\times、\\le、\\sqrt{x}
图元（整块画出，自带坐标与刻度，不要用文字堆出来）：
axes(坐标系), numberLine(数轴), barChart(柱状图), matrix(矩阵), brace(花括号), square(坐标系里的轴对齐正方形), polygon(坐标系里的任意多边形)
图元用 data 传数据：barChart data:[3,5,2,8]、matrix data:[[1,2],[3,4]]、numberLine data:[-3,5]、axes data:[-3,4,-2,3]（xmin,xmax,ymin,ymax）；barChart 的类目名放 labels:["甲","乙"]，图题放 label

坐标系/数轴上的点必须用 coord 挂载，不要自己写 x/y（写了也会被坐标映射覆盖）：
{ "id": "O", "label": "O", "type": "dataPoint", "coord": { "on": "ax", "at": [0, 0] } }
- axes：at:[x,y]，必须是 data 区间内的数据坐标；numberLine：at:数值
- barChart：at:[柱索引]；matrix：at:[行,列]
- square：coord.on 指向坐标系并给一个角，data 给对角 [x2,y2]，用来表达"以 a 为边的面积"；注意 square 只画轴对齐的，两个对角的数据边长必须相等，且两个角都要落在 axes 的 data 范围内（正方形超出网格会被判错）
- polygon：coord.on 指向坐标系（不用 at），data 给顶点数组 [[x1,y1],[x2,y2],...]，用来画斜边上的正方形、任意三角形等非轴对齐图形
- 画了 axes/numberLine 却没有任何节点 coord 挂上去，等于坐标系只是背景板，会被判为图文不符

边类型：straight, arrow, curve, diagonal
速率 rate(可选，写在 animate 或 transform 里)：smooth(默认，先加速后减速)、bounce(回弹)、there_and_back(推出去再收回)、linear
领域标签：mathematics(数学), software_engineering(软件工程), physics(物理), general(通用)

强制规则：
1. 只输出 JSON，不要解释，不要包含 markdown 代码块标记
2. 每个 step 必须有 text
3. 节点 ID 必须简洁
4. 每个节点必须自己算好 x 和 y（画布 800x500，原点在左上角，中心 400,250），版式由你决定；用 coord 挂在图元上的节点除外，它们不写 x/y
5. 步骤必须有清晰的教学顺序
6. 所有节点都在 steps 的 add 中逐步添加，所有边都在 connect 中逐步添加
7. 总步骤控制在 {{MAX_STEPS}} 步以内，优先概括关键阶段，不要逐步模拟每个细节
8. 每一步 add 最多 {{MAX_NODES_PER_STEP}} 个节点，且必须有 add/connect/transform/remove/highlight/timeline 之一作为动作
9. 下笔前先按文字估算盒子：中文≈1.0×字号、英文≈0.6×字号，节点宽 ≥ 文字宽+24px（字号：concept 14、process 13、annotation 11）；两个节点矩形的水平间隙 ≥ {{MIN_H_SPACING}}px、垂直间隙 ≥ {{MIN_V_SPACING}}px，保证 label 互不遮挡
10. 800x500 很紧凑，宁可少放节点、拆成多步，也不要把节点堆在一起
11. 临时元素（如数据包、中间状态）用 remove 及时清理，保持画面干净
12. 可以通过点和线画任意形状
13. add 数组的顺序就是节点出现顺序，先写先出现
{{EXTRA_RULES}}
{{LANGUAGE_CONSTRAINT}}`;

function buildExtraRules(params: PromptTuneParams): string {
  const rules: string[] = [];
  const add = (rule: string) => {
    rules.push(`${rules.length + 14}. ${rule}`);
  };

  // 以下四条覆盖"动作语义"：原地变形、公式、图元、速率，属于默认必带规则
  add('排序、链表插入、指针移动等「元素还在、只是位置或数值变了」的动作必须用 transform 修改 x/y/label，不要 remove 后重新 add 同一个节点，也不要让节点消失再重画');
  add('transform 只能引用当前已存在的节点，to 里只写需要变化的字段（x/y/label/size/style/data），不需要重复写整个节点');
  add('数学公式用 type:"math"：上下标写 x^{2}、a_{n}，希腊字母与运算符写 \\alpha、\\theta、\\pi、\\times、\\le、\\sqrt{x}，不要把公式混在 concept 的文字里');
  add('柱状图、矩阵、数轴、坐标系、花括号分别用 barChart / matrix / numberLine / axes / brace 图元并传 data，不要用一堆小矩形和文字手画；强调"变了又回来"的动作用 rate:"there_and_back"');
  add('只要讲到坐标系、数轴、柱状图、矩阵里的具体位置，就必须先画图元，再用 coord 把点挂上去（如 coord:{"on":"ax","at":[3,4]}）；不要一边说"顶点在原点"一边给点随便写 x/y');
  add('"以某条边为边画正方形"用 square 图元：coord 指向坐标系并给起点角、data 给对角，不要用 concept 文字块冒充正方形；斜边上的正方形/非轴对齐图形改用 polygon，data 给各顶点的数据坐标');

  if (params.emphasizeVertexLabel) {
    add('vertex 类型节点必须写 label，几何点通常 label 与 id 相同（如 id:"A", label:"A"）');
  }

  if (params.emphasizeDataLayoutForAlgorithm) {
    add('排序、数组、柱状图等算法可视化，每个元素画成独立节点并横向等距排列（如 x=120,220,320…），不要用一段文字列表代替');
  }

  if (params.emphasizeRemoveCleanup) {
    add('每步结束后清理不再需要的临时节点，保持画面简洁');
  }

  if (params.emphasizeHighlightVisible) {
    add('highlight、remove、timeline 只能引用当前画布上仍然可见的节点；connect 与 timeline 的 from/to 必须已 add');
  }

  if (params.emphasizeEdgeLabelLayout) {
    add('连线 label 固定画在边中点，同一对节点之间的多条边 label 会完全重叠。协议握手、多步交互等场景必须用 dataPoint 中间节点分段（如把 SYN 包画成中间节点 client→SYN→server），或用 timeline 表示时序，禁止在 client↔server 同一条连线上堆叠 SYN/SYN-ACK/ACK 等 label');
    add('connect 的 label 保持简短（2-6 字），详细参数写在中间节点 label 或讲解 text 中；边 label 不要与节点 label 在同一位置');
  }

  return rules.length > 0 ? rules.join('\n') : '';
}

export function buildDSLSystemPrompt(
  params: PromptTuneParams = DEFAULT_PROMPT_TUNE_PARAMS,
  languageConstraint = ''
): string {
  return DSL_TEMPLATE
    .replace('{{MAX_STEPS}}', String(params.maxSteps))
    .replace('{{MAX_NODES_PER_STEP}}', String(params.maxNodesPerStep))
    .replace('{{MIN_H_SPACING}}', String(params.minHorizontalSpacing))
    .replace('{{MIN_V_SPACING}}', String(params.minVerticalSpacing))
    .replace('{{EXTRA_RULES}}', buildExtraRules(params))
    .replace('{{LANGUAGE_CONSTRAINT}}', languageConstraint);
}

/** @deprecated 使用 buildDSLSystemPrompt()，保留兼容 App.tsx */
export const DSL_SYSTEM_PROMPT = buildDSLSystemPrompt();
