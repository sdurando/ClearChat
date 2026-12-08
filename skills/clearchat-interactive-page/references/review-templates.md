# 离线模板手册

从读者下次打开要完成的任务选 `kind`。两套前端壳（`assets/review.html` 与 `assets/product.html`）共用主题和引用组件，并各自管理本地进度。

## 共享组件

打开 [组件预览](../assets/component-preview.html) 查看两种主题、导航、结论卡、列表、时间线、引用和正文字体。视觉采用 ClearChat 工作台的中性底色和绿色定位状态。共用规则写入 `assets/components.css`，共用 DOM 逻辑写入 `assets/components.js`。构建器将资源内联到单个 HTML。

- 用 `.surface-card` 统一卡片外框，由具体模板控制内容布局和留白。
- 首屏使用 `.reading-focus` 呈现当前判断和主操作。长列表使用 `.reading-list` 与 `.reading-row`，以分隔线保持条目连续。
- `.reading-prose` 的衬线层仅用于长文精讲、题解和长原文。西文用内联 Newsreader，中文用本机思源宋体或 Noto Serif SC。未安装这些中文字体时回退到现代无衬线，如苹方、微软雅黑或系统无衬线。短卡片、导航、图示和界面控件统一使用无衬线，代码使用等宽字体。空间不足时构建器优先保留对话截图。
- `.outline-item` 与 `.segments` 共用导航状态。用 `ClearChatUI.timelineStep(list, label)` 创建纵向步骤，步骤细节可通过 `.reading-disclosure` 展开。
- 按钮从 `.btn` 开始叠加 `.btn-primary`、`.btn-soft` 等变体。原生 `disabled` 和键盘焦点由共用样式处理。
- 用 `ClearChatUI.bindTheme(toggle, translate)` 接入亮暗切换和嵌入主题同步。用 `ClearChatUI.createCitations(translate, openSource)` 生成同页编号和来源入口，由模板的 `openSource` 接入原文抽屉或离线弹窗。

## 编译与自动校验

在目标项目目录（含 `state.json`、`conversations/`）运行 Node.js 构建脚本（无需安装 npm 包）：

```sh
node "../../.agents/skills/clearchat-interactive-page/scripts/build-review.mjs" "<临时内容文件>.json" "复习.html" --check-only
```

- 处理报告后使用 `--check`，编译写入项目目录下的 `<文件名>.html`（与 `项目进展.md` 同级）并输出 JSON 校验报告。
- `--check-only`：仅校验与打印报告，不写入文件。
- 两种报告均包含 `images: { pageCount, contextOnlyCount, pageKiB, contextOnlyKiB }`。按成功内联的唯一文件计数，体积按 Base64 与文件名的序列化开销计算。正文 `screenshots` 指定的图片优先打包，也被引用时只计入正文。仅引用弹窗使用的图片另计，离线体积与编排建议写入 `warnings`。
- **稳定 `pageId`**：在输入 JSON 顶层填写稳定的 `pageId`（如 `"open-source-path"`），改文件名不会丢失 `localStorage` 进度；若省略且目标文件已存在，编译器会自动沿用旧文件的 `pageId`。
- **原文自动清洗与截断**：编译器会在构建期清理平台私有引用标记，并对超过 6000 字的单条原文上下文在段落边界截断（保留完整原文入口提示），避免离线文件臃肿。
- 原地修订模板页时，可从现有 HTML 的 `#review-data` 或 `#product-data` 取出 `data` 更新后编译回同一文件；语义不变的条目沿用原 ID，题意或标准答案发生实质变化时更换题目 ID。

`review.html` 会把相同 `group` 合并进同一个目录组。宽屏可展开组导航；窄屏用顶栏「目录」打开。章节名写成简短主题，卡片说明补充边界、错因或验证方法。启用学习路线时，`intro` 展示在路线首屏。

---

## 一、`study` / `comparison` / `procedure`（`review.html`）

### 通用顶层字段

- `kind`：`"study"` | `"comparison"` | `"procedure"`。
- `title`：具体主题；可选 `pageId`（稳定进度标识）、`lang`（`"zh"` 默认或 `"en"`）、`intro`（阅读引导）及 `introCite`（非空消息别名数组）。
- `items[]`：每项必填唯一 `id`（字母、数字、`-`、`_`）、`title`、`cite`（真实消息别名数组）；可选 `group`（章节或模块名）与 `tags`（最多 32 字符的非空字符串数组）。
- `sources`：按被引用别名填写同对话问答配对，`correction` 可补充影响解读的消息。页面按原对话顺序显示。可选 `purposes` 为 `question`、`answer`、`correction` 标注用途，取 `attempt`、`observation`、`decision` 或 `clarification`。两套模板共用离线截图打包。
  ```json
  { "sources": { "m0002": { "question": "m0001", "answer": "m0002", "purposes": { "question": "attempt" } } } }
  ```
- **富文本与公式**：`body`、`explanation`、`front`、`back`、`prompt`、`hint`、`options`、`path.stages[].summary`、`path.stages[].goal` 支持轻量 Markdown（`##`/`###` 标题、表格、列表、引用、代码块、离线 `data:image/...` 配图）与标准 LaTeX 公式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`），前端壳以零依赖原生 MathML 安全渲染。

### 三种模板专属字段

| kind | 内容字段 | 交互能力 |
| --- | --- | --- |
| `study` | 每项 `body` 写知识点；可选 `status` / `statusText` 标明学习状态。可选 `path`（学习路线）、`questions[]`（`id, topic, prompt, explanation, cite`，可选 `formula, hint`，客观题加 `options, correct`）与 `flashcards[]`（`id, topic, front, back, cite`） | 路线推进（可选）、精讲目录、按章/题型/未做筛选、随机 10 题快刷、题号状态矩阵、解答题分步揭晓、闪卡记忆、错题重练 |
| `comparison` | 顶层 `options[]` 为候选名称；每项为比较维度，`values[]` 按候选顺序填文字，未讨论填 `null` | 「只看差异」与按维度筛选，保留个人筛选状态 |
| `procedure` | 每项是一步，`body` 写操作与前置条件，`expected` 写成功信号或注明未记录；可选 `branch: { when, to }` | 按序勾选、刷新续用、异常分支跳转 |

### `study` 学习路线模式（`path`）与学习状态词表

当对话核心是分阶段学习路线、练习和验收时，使用 `kind: "study"` 并填写 `path`。首屏用一张卡写清当前阶段、马上能做的任务与后续阶段。纵向路线默认展开当前阶段，其他阶段可展开查看验收、练习和资料。

- **学习状态词表**（可用于 `path.stages[].status` 与 `items[].status`）：
  - `planned`（待开始）
  - `next`（下一关）
  - `taught`（已讲解）
  - `practiced`（已练习）
  - `verified`（独立验收）
  - `retained`（复习通过）
  可用 `statusText` 补充具体说明（如「对话中已讲评，待无提示重测」）。读者可在页面上更新自己本机进度，不覆盖原对话记录。
- **`path` 字段结构**：
  - `title?`：路线名称
  - `current?`：当前所在阶段的 `id`
  - `nextAction?`：起始阶段的一句话可执行指令。完成该阶段后，首屏切换到下一未验收阶段的说明。
  - `stages[]`（必填，至少 1 项）：每项含 `id, title`，可选 `status, statusText, goal, summary, cite`，以及：
    - `nextAction?`：该阶段的动作说明。需实际作答时填 `{ "label": "做一次无提示复习", "intent": "practice" }`，并通过 `topics` 关联至少一道题。
    - `topics?: string[]`：关联的 `items[].id` 列表，自动生成跳转精讲与「练本阶段题目」按钮
    - `checks?: [{ id, label, note?, cite? }]`：可勾选的阶段验收清单（存入 `localStorage`）
    - `resources?: [{ label, note?, url?, cite? }]`：学习资料索引。有 HTTP(S) 地址时，将资料名称渲染为带下划线的链接，点击在新标签页打开。

### 关系图 `graph`（可选，三种模板通用）

仅在存在非线性依赖、分支或因果时填写：`nodes[]`（`id, label`，可选 `summary, layer, topic, cite`）、`edges[]`（`from, to`，可选 `label`）、可选 `title`。

### `study` + `path` 最小填充稿

```json
{
  "kind": "study",
  "pageId": "python-control-path",
  "title": "自动化学生开源学习路线",
  "path": {
    "current": "stage-python",
    "nextAction": "不看笔记重写速度分类函数，再开始 NumPy 数组",
    "stages": [
      {
        "id": "stage-python",
        "title": "Python 基础与传感器练习",
        "status": "practiced",
        "statusText": "对话中已讲评，待无提示重测",
        "goal": "能独立写函数、循环、列表与字典，并核对边界值",
        "topics": ["sensor-loop"],
        "checks": [{ "id": "speed-fn", "label": "无提示重写 check_speed(speed)" }],
        "resources": [{ "label": "NumPy 官方 Learn", "url": "https://numpy.org/learn/" }],
        "cite": ["m0073"]
      }
    ]
  },
  "items": [
    { "id": "sensor-loop", "title": "列表、字典遍历与边界条件", "status": "practiced", "body": "<核心要点、边界与错因>", "cite": ["m0073"] }
  ],
  "questions": [
    { "id": "speed-check", "topic": "sensor-loop", "prompt": "<独立作答题面>", "explanation": "<预期输出与验收条件>", "cite": ["m0065"] }
  ],
  "sources": {
    "m0065": { "question": "m0064", "answer": "m0065" },
    "m0073": { "question": "m0072", "answer": "m0073" }
  }
}
```

### 长对话全量收题协议

遇到多轮刷题、阶段测或错题批改时，严格执行：

1. 按章节分段通读项目范围内的 `conversations/*.md`，逐题登记章节、原题号/小题号、题干锚点及作答/订正/讲评锚点；一条消息含多道独立题时逐题拆出。
2. 完整收录用户做过的题、错题与阶段测，**禁止**每章只抽样 4–5 题。重复讲评并入同一题并保留改变结论的引用；条件或问法改变的变式单列；缺失题干图片或未确认答案时如实标明缺口。
3. 超过 50 题时按章分批精修，**禁止**用 30 字以内一句话代替解答。每题保留 3–4 步完整推导（审题条件、公式与成立理由、关键代入化简、具体易错点）；每章精讲用 `##`/`###` 与 Markdown 表格组织核心定理、公式速查表与高频错因。
4. 善用 `items[].group` 分章、`questions[].formula` 单列标准 LaTeX 公式、`questions[].hint` 写简短解题入口提示（计算/证明题优先补齐）；多步解答题的 `explanation` 用 `1. ... / 2. ... / 3. ...` 编号列表，前端壳会自动支持「逐步看解析」。题面统一使用标准 LaTeX `$...$`，分式一律用 `\frac{分子}{分母}` 而非 ASCII 斜杠 `/`（如 `4/(\omega^2+4)` 应写成 `\frac{4}{\omega^2+4}`），避免 `$ ... $` 闭合前残留尾随空格，并清理选择题正文里残留的原卷编号（如 `1. `）；闪卡 `flashcards[]` 覆盖各章高频公式与易错口诀（建议 20–35 张）。编译时用 `--check` 核对题单与最终题目数量。

---

## 二、`product` 产品与方案全景（`product.html`）

仅用于**产品规划、技术架构、方案选型、竞品评估或商业/硬件调研**。顶层必填 `title`、`kind: "product"`、`sources`，可选 `pageId`、`lang`、`subtitle`、`subtitleCite`、`badges`、`evidence`、`nextSteps`、`primaryAction`、`collapsedSections`、`pivotsDefaultOpen`。模块按材料填写。

### 对话可视化优先原则

HTML 的职责是把长对话转化为清晰、可交互的可视化页面（定位概览、演进路线、架构链路、方案对比与象限图、取舍张力、案例演示），而不是重复堆砌“核对清单 / 标星 / 核对按钮 / 多处下一步”。Hero 简洁交代标题（同步最新项目名与定位）与不与首屏卡片重复的副标题（非练习场景不配置 `primaryAction`）；用克制的 `[1]` 原文角标支撑按需追溯，把重度核对留给 Markdown 正文工作区。`nextSteps` 仅在确实有明确后续事项时做轻量收尾放在文末，不要和 `deepDives` 里的清单重复。

- **阅读顺序与默认折叠**：无本地截图时，`sec-journey` 会自动渲染为横向流程卡，建议通过 `sectionOrder` 将高信息密度的 `sec-anchors → sec-pivots → sec-arch → sec-matrix → sec-tensions` 排在纯文字 `sec-journey` 之前；有真实截图时可将左图右文 `sec-journey` 靠前展示。历史实验、旧版耗时或推广归档等背景参考项应放入 `sec-deep` 并配置 `collapsedSections: ["sec-deep"]` 默认折叠。
- **对比矩阵与四象限**：`matrix.columns` 优先带上具体代表产品名（如 `Mem0 / Supermemory`）；当讨论涉及清晰生态位差异时，补充 `xAxis`、`yAxis` 与 `quadrantPoints`（前端会将坐标轴与点名直接绘制在图上），并在副标题注明口径（如「按对话归纳」）。

### 题库自动进度联动（`study` 补充）

当 `study` 页面拥有完整题库（≥ 6 题）且 `path.stages` 的每个阶段都关联了题库知识点时，前端会自动隐藏手工验收复选框和状态下拉框，直接根据用户在「刷题」中的真实掌握数实时计算并展示各阶段进度，无需在数据里重复强调人工验收打卡。

### 长对话产品复盘全量扫描协议

1. 超过 50 条消息或含多张截图时，通扫全部用户轮次、含图轮次，以及最新总结、README 和状态报告。标记时间轴、用户修正和改变决定的转向，覆盖中段与末尾。
2. 精读转折前后的问答、图片与后续确认。逐条核对结论的主体、时间、适用版本、证据状态及原消息。截图支撑界面可见，测试结论要有实际结果。
3. 把可核实的元讨论纠偏或范围边界补进对应段落，保留原消息引用。发布前回查现行结论是否反映了后续修正，案例证据是否与所述路径和版本对应。

### 核心模块

| 模块 | 内容与字段 |
| --- | --- |
| `anchors[]` | 首屏核心判断与边界。填 `label, title`，可选 `status, statusText, body, bullets, cite` |
| `pivots[]` | 按讨论顺序记录转向。填 `id, title, oldAssumption, painPoint, decision`，可选 `step, takeaway, status, statusText, cite`；暂缓路线填 `detour: { label, note, cite? }` |
| `nextSteps[]` | 短小、有依据的未决事项。填写后自动启用快读分层布局 |
| `journey` | 代表案例演示。填写 `title, items`，并用 `subtitle` 交代案例与项目的关系，旧输入可省略副标题。步骤字段同 `stages`，可用 `tag` 表示证据状态，`flow: [{ label, detail? }]` 展示同一步内的简短因果或交接 |
| `architecture` | 仅当职责或依赖容易混淆时使用。填 `nodes`（`id, label`，可选 `sub, layer, status, statusText, summary, details, cite`）、`edges`（`from, to`，可选 `label, style: "solid" \| "dashed", cite`），可选 `title, subtitle, legend, routes` |
| `matrix` | 横向对比。填 `columns: [{ id, name }]`、`rows: [{ label, values, cite? }]`（`null` 表示未核对，0–3 渲染为星点刻度，计量值用带单位文本）。可选 `title, subtitle, xAxis, yAxis, quadrantPoints, callouts`。单元格平均超过 20 字且无象限时，前端自动渲染为多方案卡片布局避免横滚 |
| `deepDives` | 深入核查专题。填 `tabs: [{ id, label, blocks, summary?, cite? }]`，可选 `title` |
| `tensions[]` | 有条件的取舍张力。填 `id, title, optionA, optionB`（各含 `label`，可选 `summary, points`），可选 `status, statusText, verdict, cite` |

对三项及以上竞品或候选方案做同口径比较时，优先使用 `matrix`，列是候选，行是共享维度。普通 `table` 用于明细、观察记录或规格清单，列由内容决定。两组及以上核心路线取舍优先使用 `tensions`。用 `sectionOrder` 让重要对比和取舍出现在主阅读顺序。

### `product` 状态词表与快读控制

- 章节副标题只补充读表或读图所需的范围、单位、比较口径等信息。选型判据放进对比维度或结论。节点只用短标题即可识别时省略 `sub`，具体职责、条件和验证方法写进 `summary` 或 `details`。

- **状态值**：`live`（已落地）、`decided`（已决定）、`open`（待权衡或验证）、`rejected`（已放弃）。需要说明证据成熟度时，在 `statusText` 或正文沿用「已实测 / 界面可见 / 作者报告 / 已定方向 / 待核验 / 已推翻」。
- **阅读顺序**：用 `sectionOrder` 依次列出有内容的章节 ID。未列出的章节沿用默认顺序接在后面，目录和正文同步。可用 `sectionLabels` 为目录提供简短题名，如 `{"sec-deep":"验证与依据"}`。可用 ID 有 `sec-journey`、`sec-anchors`、`sec-pivots`、`sec-next`、`sec-arch`、`sec-matrix`、`sec-deep`、`sec-tensions`。
- **快读折叠**：旧式布局有 `nextSteps` 且未设置 `sectionOrder` 时，默认折叠 `sec-arch` 与 `sec-tensions`。指定顺序时默认展开，也可用 `collapsedSections` 指定次要的案例、架构、对比、专题或取舍章节。
- **转向默认展开**：可选 `pivotsDefaultOpen: "none" | "first" | "latest"`，分别表示全部收起、展开第一条、展开时间顺序最后一条。省略时沿用模板默认行为。
- **`primaryAction`**：如 `{ "label": "查看方案对比", "section": "sec-matrix" }` 或指向 `sec-deep` 内某个 `tabId` / `blockId`。启动复习时加 `"intent": "practice"`，编译器会核对目标是否为实际练习块。目标章节默认展开。
- **架构路径**：用 `routes: [{ id, label, nodes, changes? }]` 列出每个场景的节点 ID。共享节点只定义一次，切换时展示由该路径节点构成的关系。`nodes` 的顺序决定首个节点及同层排列，`layer` 决定结构层次。窄屏保留每个节点的交接目标和关系。可用 `changes: { title, items: [{ label, before, after, cite? }] }` 展示一次有来源的修改。
- **来源分层**：演进与架构节点的 `cite[0]` 显示在标题旁，其余来源按需展开；重复或补充核对材料可归入顶层 `evidence: string[]` 来源目录。

### `deepDives` 专题块类型

| `type` | 适用场景与关键字段 |
| --- | --- |
| `barChart` | 耗时/指标条形图：`title, unit, bars: [{ label, value, waitValue?, tag?, note?, cite? }]`，可选 `activeLabel, waitLabel` |
| `columnChart` | 柱状对比：`title, unit, items: [{ label, value, highlight?, note?, cite? }]` |
| `stages` | 流程/旅程阶段：`items: [{ label, note?, tag?, pct?, value?, unit?, screenshots?, cite? }]`，可选 `title, interactive`（无实测数时省略数字用等权卡片或交互切换） |
| `table` | 明细表：`headers, rows: [{ cells, cite? }]`，可选 `title` |
| `cards` | 要点卡片：`items: [{ title, badge?, status?, body?, bullets?, cite? }]`，可选 `title` |
| `checklist` | 可持久化核对清单：`id, items: [{ id, label, note?, cite? }]`，可选 `title, collapsed` |
| `versionCompare` | 两版对照：`title, before, after`（各含 `label, summary, cite?, screenshots?`） |
| `changeSet` | 逐项变化：`title, items: [{ label, before, after, cite? }]` |
| `decisionLedger` | 决策账本：`title, items: [{ title, choice, alternative, reason, revisit?, status?, statusText?, cite? }]` |
| `practice` | 产品文档内的单个校验小练：`id, title, prompt, answer, criteria, cite?`（成套学习与路线请使用 `study`） |

`screenshots` 填 `{ source, index?, caption, preview? }`（`index` 为消息内图片序号，从 0 开始，锚点须写入 `sources`），编译器优先内联本地图片。原图留白较多时可用 `preview: { x, y, width, height }` 指定百分比取景区域。点击仍打开完整原图。

截图图注用短标题。阶段状态只有会影响读者理解时才显示，正文、状态和图注各自保留独有信息。
