# 时间轴编辑工具 v1.0 · 架构设计文档

> 本文档面向维护与演进本仓库的工程师与 Agent，聚焦 v1.0 的架构约束、选型边界、核心算法与模块分层。需求验收基线见 [REQUIREMENTS.md](REQUIREMENTS.md)，最小选测指南见 [tests/TESTING.md](tests/TESTING.md)。

---

## 1. 目标与离线 `file://` 运行约束

时间轴编辑工具 v1.0 的核心交付形态是**纯离线单页桌面级应用**：构建完成后，用户可直接双击 [dist/index.html](dist/index.html) 在 `file://` 协议下长期运行，不依赖任何本地 HTTP 服务或后台进程。

### 1.1 `esbuild --format=iife` 单脚本打包

依据 [build.mjs](build.mjs) 与 [src/index.html](src/index.html)：

- 浏览器在 `file://` 下加载 `<script type="module">` 会触发跨源（CORS）拦截；因此构建管线将入口 [src/app.ts](src/app.ts) 通过 `esbuild` 以 `format: 'iife'`、`globalName: 'TimelineApp'`、`platform: 'browser'`、`target: ['chrome114', 'edge114']` 打包为单一脚本 `dist/app.js`。
- [src/index.html](src/index.html) 仅通过普通 `<script src="app.js"></script>` 与 `<link rel="stylesheet" href="app.css|print.css">` 加载静态产物，运行时**不执行任何外部 `fetch()`**（所有依赖库静态打入 `dist/app.js`）。
- ZIP 后台多线程（`@zip.js/zip.js` 的 `useWebWorkers: true`）通过库内置的 `Blob` / 内联 Worker 在 `file://` 下独立运行，无需外部 Worker `.js` 文件。

### 1.2 TypeScript 严格模式与 Node 原生运行对齐

依据 [tsconfig.json](tsconfig.json)，工程开启了严苛的静态检查与可擦除语法约束：

| 编译选项 | 架构作用 |
|---|---|
| `strict` + `noUncheckedIndexedAccess` | 索引访问（`Record` / `Array`）强制返回 `T \| undefined`，在编译期消灭大量空节点/越界访问缺陷 |
| `verbatimModuleSyntax` | 强制纯类型导入显式使用 `import type`，避免类型擦除后残留无效运行时导入 |
| `allowImportingTsExtensions` | 相对导入统一显式携带 `.ts` 后缀，使源码无需转译即可被 Node.js 22.18+ / 24+ 原生运行 |
| `erasableSyntaxOnly` | 禁止 `enum`、参数属性等非擦除语法，保证 `core/` 与 `tests/` 可直接由 Node 原生剥离类型运行 |
| `isolatedModules` + `noEmit` | 类型检查（`tsc --noEmit`）与打包（`esbuild`）职责分离，保持毫秒级构建反馈 |

### 1.3 DOM 安全约束

UI 层严格禁止使用 `innerHTML`、`outerHTML` 与 `insertAdjacentHTML`。所有视图节点一律通过 [src/ui/dom.ts](src/ui/dom.ts) 提供的强类型 `h()` 与 `svgEl()` 构造（文本默认以 `TextNode` 写入），从机制上杜绝 XSS 与 HTML 注入风险。

---

## 2. 成熟库选型与边界职责

### 2.1 运行时依赖矩阵（共 7 个直接依赖）

| 依赖库（`package.json`） | 所在模块 | 核心职责 | 关键配置与边界注意 |
|---|---|---|---|
| `immer` (`^10.1.1`) | [src/core/store/store.ts](src/core/store/store.ts) | 不可变内容状态更新、结构共享与增量正反向补丁 | 顶层调用 `enablePatches()`；通过 `freeze(..., true)` 冻结 `ProjectContent`；仅在 `patches.length > 0` 时推进修订号 |
| `@zip.js/zip.js` (`^2.7.57`) | [src/core/zip/zip.ts](src/core/zip/zip.ts) | ZIP64 流式打包、切片随机访问读取与 Worker CRC32 校验 | **必须显式开启 `checkSignature: true`**（否则 `level: 0` 存储条目默认跳过 CRC32 校验）；读取端用 `BlobReader` 随机读中央目录；写出端 `zip64: true`、`level: 0`、`keepOrder: true`，支持 `writeZipToStream` 流式直写 `FileSystemWritableFileStream`；Node 单测中按 `typeof Worker !== 'undefined'` 自动关闭 Worker |
| `valibot` (`^1.0.0`) | [src/core/model/schema.ts](src/core/model/schema.ts)、[src/core/settings/settings.ts](src/core/settings/settings.ts) | 项目 v4 与工作空间配置 v1 的入口结构校验 | 使用 `v.safeParse` / `v.custom` / `v.object` 验证顶层类型、版本号与字面量，配合业务校验统一抛出中文错误消息 |
| `idb` (`^8.0.2`) | [src/platform/draft-db.ts](src/platform/draft-db.ts) | 草稿库（`timeline-edit`）与写回备份库（`timeline-edit-backups`）的 Promise 化读写 | 无浏览器 IDB 或隐私模式时通过 `available()` 与内部捕获静默降级；工作空间缓存 [src/platform/workspace-db.ts](src/platform/workspace-db.ts) 另以轻量原生 IDB + 内存 Map 双层封装 |
| `marked` (`^15.0.7`) | [src/core/markdown/import.ts](src/core/markdown/import.ts) | Markdown 文档块级词法解析 | 仅调用 `marked.lexer()` 解析围栏代码块（```` ``` ```` / `~~~`）、标题、引用与列表，避免手写词法状态机误判代码块内的 `#` |
| `diff` (`^8.0.2`) | [src/core/merge/merge.ts](src/core/merge/merge.ts) | 三方合并冲突面板中的多行正文行级差异对比 | 调用 Myers $O(ND)$ 算法的 `diffLines()` 生成 `same` / `del` / `add` 差异序列，避免长文本 $O(N \times M)$ 卡顿 |
| `nanoid` (`^5.1.5`) | [src/core/utils/id.ts](src/core/utils/id.ts) | 抗碰撞唯一 ID 生成 | 使用 `customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 12)` 并拼接业务前缀（`pg_` / `ax_` / `nd_` / `as_` / `dr_` / `ft_`） |

### 2.2 为什么画布 UI 与三方结构合并保留原生实现

- **画布与面板保留无框架原生 DOM**：时间轴主轴断轴排版、圆环几何定位、`ResizeObserver` 驱动的 SVG 四态连接线、折叠状态下的「正在输入」祖先浮标与 `FocusKeeper` 选区恢复均高度依赖精确的同步 DOM 测量与局部节点替换（`patchNodeCard`）。原生 DOM + `nodeElMap` 直接操控可避免虚拟 DOM 调度与真实布局测量互相打架，同时保持单脚本零框架运行时开销。
- **三方结构合并保留领域专用实现**：合并对象不是普通文本或通用 JSON Patch，而是具有「扁平节点字典 + 跨轴/跨页容器归属 + 子节点有序数组 + 悬空链接自愈」语义的时间轴图结构。[src/core/merge/merge.ts](src/core/merge/merge.ts) 直接基于实体索引与容器放置（placement/order）实现自动合并与四类结构冲突识别，逻辑自洽且无外部黑盒约束。

---

## 3. v4 数据模型与内容/浏览状态解耦

### 3.1 `Project` v4 完整结构

依据 [src/core/model/types.ts](src/core/model/types.ts) 与 [src/core/constants.ts](src/core/constants.ts)：

```json
{
  "format": "timeline-edit",
  "version": 4,
  "meta": {
    "title": "未命名项目",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  },
  "viewState": {
    "view": "vertical",
    "activePage": "pg_xxxxxxxxxxxx",
    "connector": "curve",
    "collapsed": {
      "nd_xxxxxxxxxxxx": true
    }
  },
  "assets": {
    "as_xxxxxxxxxxxx": {
      "name": "photo.png",
      "mime": "image/png",
      "mode": "embed",
      "path": "",
      "file": "assets/as_xxxxxxxxxxxx.png"
    }
  },
  "pages": [
    {
      "id": "pg_xxxxxxxxxxxx",
      "title": "页面一",
      "axes": [
        {
          "id": "ax_xxxxxxxxxxxx",
          "title": "主时间轴",
          "nodes": ["nd_xxxxxxxxxxxx"]
        }
      ],
      "unfiled": []
    }
  ],
  "nodes": {
    "nd_xxxxxxxxxxxx": {
      "id": "nd_xxxxxxxxxxxx",
      "title": "节点标题",
      "body": "",
      "time": "",
      "color": "",
      "media": [{ "asset": "as_xxxxxxxxxxxx", "caption": "" }],
      "links": [{ "type": "web", "target": "https://example.com", "label": "示例" }],
      "children": []
    }
  }
}
```

> [!NOTE]
> v1.0 明确定版为 `version: 4`，不再兼容 v1–v3 旧项目文件或节点内 `node.collapsed`（仅在规范化入口 `normalizeProject()` 中把遗留 `item.collapsed` 迁移到 `viewState.collapsed`）。

### 3.2 `ProjectContent` 与 `ViewState` 解耦收益

[src/core/store/store.ts](src/core/store/store.ts) 将项目数据拆分为两块独立状态：

- **`ProjectContent`（`meta`、`assets`、`pages`、`nodes`）**：受 `immer` 冻结管理，唯一允许通过 `commit()` 修改；参与 `currentRev` 递增、`undoStack`/`redoStack` 补丁记录、`isDirty()` 脏检查与三方合并。
- **`ViewState`（`view`、`activePage`、`connector`、`collapsed`）**：纯浏览视角状态，存储在可变局部对象中。
  - 切换纵横视图（`setView`）、连接线样式（`setConnector`）、切换页面（`setActivePage`）或折叠/展开节点（`toggleCollapse`）只发射 `origin: 'view', transient: true` 通知，**不递增 `currentRev`、不进撤销栈、不清重做栈、不标脏**。
  - 执行 `undo()` / `redo()` 仅对 `content` 回放补丁，**保留用户当前的视图方向、连接线、当前页与存活节点折叠态**，仅在目标页面或节点已被撤销删除时通过 `sanitizeViewAndSelection()` 自动兜底（回退首页、清理失效或无子节点折叠项）。
  - 保存 zip 或草稿时通过 `serialize()` 将 `content` 与 `viewState` 合并导出，既记住上次浏览视角，又彻底消除了「切视图/折叠误标脏」与「浏览操作污染撤销历史 / 引发三方合并假冲突」的问题。

### 3.3 防爆栈显式栈遍历与防原型污染

- **显式栈遍历（3000+ 层深树安全）**：[src/core/model/schema.ts](src/core/model/schema.ts) 的 `traverseRoots()` 与 [src/core/model/tree.ts](src/core/model/tree.ts) 的 `locateNode()`、`subtreeIds()`、`docOrder()`、`pageOrder()`、`isInside()` 等全部树遍历均采用显式数组栈（`stack.push` / `stack.pop`）配合 `MAX_TRAVERSAL_STEPS = 200_000` 步数守卫，杜绝深树递归引发 `RangeError: Maximum call stack size exceeded`。
- **防原型污染**：[src/core/utils/format.ts](src/core/utils/format.ts) 提供 `hasOwn(record, key)`（基于 `Object.hasOwn`）与 `setOwn(record, key, value)`——对普通对象使用 `Object.defineProperty` 写入自有可枚举属性，对 Immer `Draft` 代理显式拦截 `'__proto__'`，确保恶意 JSON 键名（`__proto__` / `constructor`）绝不污染 `Object.prototype`。

---

## 4. Immer 增量补丁撤销栈与保存点永久保留算法

[src/core/store/store.ts](src/core/store/store.ts) 围绕整数修订号与补丁栈实现了轻量且无损的撤销重做体系：

### 4.1 补丁生成与 $O(1)$ 脏检查

1. `commit(label, mutate, opts)` 使用 `produceWithPatches(content, mutate)` 生成业务改动的 `patches` 与 `inversePatches`。若 `patches.length === 0`，直接返回 `false`（空操作不留历史）。
2. 随后对 `nextContent` 再生成一次 `draft.meta.updatedAt = nowIso` 的补丁并合并：`fullPatches = [...patches, ...tsPatches]`、`fullInverse = [...tsInverse, ...inversePatches]`。这保证**全部撤销回起点时，`meta.updatedAt` 也精确还原**。
3. 每次有效提交递增 `currentRev = nextRev++`；脏检查 `isDirty()` 仅比较 `currentRev !== savedRev`，复杂度严格为 **$O(1)$**。

### 4.2 500ms 滑动窗口合并与嵌套 `batch()`

- **输入合并（`COALESCE_MS = 500`）**：面板字段（`title:<id>`、`body:<id>`、`time:<id>`、`caption:<id>:<idx>`、`pagetitle:<id>`、`axistitle:<id>`、`projecttitle`）在 500ms 内的连续修改合并为栈顶同一条 `UndoEntry`：`top.patches.push(...fullPatches)`，`top.inversePatches = [...fullInverse, ...top.inversePatches]`，同时刷新 `top.afterRev` 与 `top.afterSelection`。
- **强制断开合并**：任何不带相同 `coalesce` 键的操作、`batch()`、`undo()`、`redo()`、`load()`、`reset()` 以及 **`markSaved()`** 均会立即把 `lastCoalesceKey` 置为 `null`。因此保存后键入的第一个字符必定开启新撤销步，撤销一步即可精确退回 `savedRev`。
- **嵌套批处理（`batch`）**：通过 `batchDepth` 支持任意层嵌套；仅在最外层退出（`batchDepth === 0`）且累积 `batchPatches.length > 0` 时压入一条 `UndoEntry` 并发射一次变更事件。

### 4.3 超限淘汰时的保存点永久保留

当 `undoStack.length > UNDO_LIMIT`（`100`）触发栈底淘汰时，`pushUndoEntry()` 执行以下保底逻辑：

```ts
const oldest = undoStack[0]!;
if (oldest.beforeRev === savedRev && undoStack.length >= 2) {
  const second = undoStack[1]!;
  const merged: UndoEntry = {
    label: second.label,
    patches: [...oldest.patches, ...second.patches],
    inversePatches: [...second.inversePatches, ...oldest.inversePatches],
    beforeRev: oldest.beforeRev, // 永久锚定在 savedRev
    afterRev: second.afterRev,
    beforeSelection: oldest.beforeSelection,
    afterSelection: second.afterSelection,
  };
  undoStack.splice(0, 2, merged);
} else {
  undoStack.shift();
}
```

- **正向补丁**按时间先后正序拼接（`oldest` → `second`）；
- **反向补丁**按回放顺序逆序拼接（先撤销 `second`，再撤销 `oldest`）；
- 通过把保存点所在的首条记录与次旧记录不断折叠为一条跨度更长的增量条目，即使连续编辑数千步，只要一路撤销回栈底，`currentRev` 依然能回到 `savedRev` 并精确消除脏状态。

---

## 5. 画布渲染、连接线与焦点保持架构

### 5.1 `nodeElMap` 与 $O(1)$ 单卡局部替换

在 [src/ui/controller/app-controller.ts](src/ui/controller/app-controller.ts) 的渲染分发流水线中：

- 当 `store.subscribe` 收到 `origin === 'panel'` 且 `nodeId !== null`、`field !== 'color'` 的变更时，直接调用 `canvasView.patchNode(nodeId)`（即 [src/ui/canvas/node-card.ts](src/ui/canvas/node-card.ts) 中的 `patchNodeCard`）。
- `patchNodeCard` 通过 `nodeElMap.get(nodeId)` 在 $O(1)$ 内找到对应 `<li class="node">`，仅用 `buildNodeCard()` 重建其直属 `.node-card` 并 `item.replaceChild(newCard, oldCard)`，**保持所有兄弟节点、子树 DOM 与右侧属性面板完全不动**（2000 节点规模下单次按键重绘实测 `< 16ms`）。
- 若节点被折叠隐藏（不在画布 DOM 中）或 `ownColor` 改变（影响子树分支继承色），`patchNodeCard` 返回 `false`，自动回退 `canvasView.renderFull()`。

### 5.2 `sizer + stage` 缩放双层与 SVG 连接线自适应重绘

1. **缩放双层结构（[src/ui/canvas/zoom.ts](src/ui/canvas/zoom.ts)）**：
   - `.canvas`（滚动容器）→ `.canvas-sizer`（按 `Math.ceil(width * scale)` / `Math.ceil(height * scale)` 撑开真实滚动区域）→ `.canvas-stage`（应用 `transform: scale(s)` 与 `transform-origin: 0 0`）→ `.axes`。
   - 缩放范围 `0.3 ~ 2.5`（步进 `0.1`），`fit()` 仅在内容溢出视口时缩小且不超过 `1`；`Alt + wheel` 拦截默认行为强制改为 `scrollLeft` 横向滚动。
2. **SVG 四种连接线与合帧重绘（[src/ui/canvas/connectors.ts](src/ui/canvas/connectors.ts)）**：
   - 支持 `curve`（三次贝塞尔）、`rounded`（最大倒角 `CORNER_RADIUS = 12` 的二次贝塞尔圆角折线）、`orthogonal`（直角折线）、`straight`（直线），内部将纵向/横向统一映射到 `(主轴 a, 交叉轴 c)` 坐标系计算路径 `d`。
   - 测量父子 `.node-card` 的 `getBoundingClientRect()` 减去 `.axes` 左上角偏移后**除以当前缩放比 `scale`** 还原为 SVG 用户坐标。
   - `ResizeObserver` 监听 `.axes`、图片 `load`、字体加载与缩放变化，统一经 `connectors.schedule()` 在 `requestAnimationFrame` 中合帧重绘。

### 5.3 `FocusKeeper` 与折叠祖先 `.typing-hint` 浮标

[src/ui/panel/focus-keeper.ts](src/ui/panel/focus-keeper.ts) 解决面板重建失焦与盲打提示问题：

- **光标与滚动保护**：面板整块重绘前 `capture()` 记录当前聚焦 `[data-field]` 控件的 `selectionStart` / `selectionEnd` 与 `textarea.scrollTop`；重绘后 `restore()` 精确定位并 `focus({ preventScroll: true })` 恢复选区与滚动偏移。画布上 `.node-toggle` 折叠按钮在 `mousedown` 阶段调用 `event.preventDefault()`，点击折叠时绝不抢走面板输入框焦点。
- **祖先「正在输入」浮标**：`syncTypingHint()` 在焦点处于面板输入框且主选中节点不在当前画布 DOM（被祖先折叠）时，沿 `store.locate(cur)?.parentId` 向上查找**最近的可见祖先** `<li class="node">`，在其 `.node-edge`（紧邻 `.node-toggle`）旁挂载 `<span class="typing-hint">正在输入：<节点名> · <字段名></span>` 并标记 `.is-typing`。多层展开时浮标自动下移，目标节点可见或面板失焦后自动清除。

---

## 6. 方案 A：Canvas 2D 两遍排版 PNG 导出架构

v1.0 彻底废除了旧版「SVG `<foreignObject>` + 25MB 字体全量转 34MB Base64 内嵌」的高内存方案，改由 [src/ui/features/print/png-canvas.ts](src/ui/features/print/png-canvas.ts) 实现纯 Canvas 2D 两遍排版绘制：

1. **直接复用 `FontFace` 字体**：导出前等待 `await document.fonts.ready`，通过 `resolveEffectiveTypography()` 读取当前生效的四角色排版配置（`ui` / `title` / `body` / `time`）及 `fonts.getFontFamilyForRole()`，与打印预览的 `computePrintTypographyPt()` 保持同一比例关系，零 Base64 编码开销。
2. **图片素材预解码**：`preloadImages()` 收集打印范围内的图片资产，优先使用 `createImageBitmap(blob)` 解码（SVG 等不支持格式回退 `HTMLImageElement`），导出结束后在 `finally` 中释放全部 `ImageBitmap` 与临时 Object URL。
3. **第 1 遍：测量与指令收集（`layoutOutline`）**：
   - 在逻辑宽度 `LOGICAL_WIDTH = 856`（边距 `48`，缩进步长 `24`，最大缩进深度 `14`）下创建测量上下文；
   - `wrapText()` 按空白、连续 ASCII 词串（`[\x21-\x7e]+`）与 Unicode 代理对分词，结合 `ctx.measureText()` 实现中英文混排折行（超长 URL/单词自动降级逐字符断行）；
   - 按层序生成绘制指令列表：`vlines`（子节点左侧 `2px` 分支色竖线）、`bgCmds`（分隔线、节点圆点 `r=4.5`）、`fgCmds`（标题、时刻圆角胶囊、正文、保持宽高比的图片缩略图或虚线「未关联」占位框、音视频条目与链接徽章），并确定精确总高度 `logicalHeight`。
4. **第 2 遍：倍率保护与绘制输出**：
   - 默认导出倍率为 `DEFAULT_SCALE = 2`；`clampScale()` 受单边上限 `MAX_SIDE = 16000` 像素与总像素上限 `MAX_PIXELS = 60_000_000` 双重约束，超出时自动下调倍率（最低 `MIN_SCALE = 0.5`）。
   - 创建目标 `<canvas>` 铺白底 `#ffffff` 并执行 `ctx.setTransform(actualScale, 0, 0, actualScale, 0, 0)`，依次绘制 `vlines` → `bgCmds` → `fgCmds`，最后经 `canvas.toBlob(..., 'image/png')` 生成无跨源污染的 PNG 文件下载。

---

## 7. 完整源码与测试目录分层树

```text
timeline-edit/
├── package.json                          # 工程脚本（typecheck / build / test / test:unit / test:stress）与 7 个运行时依赖
├── tsconfig.json                         # TypeScript 严格模式与可擦除语法配置
├── build.mjs                             # esbuild 单文件 IIFE 打包与静态资源拷贝脚本
├── AGENTS.md                             # Agent 开发与最小选测硬规则
├── REQUIREMENTS.md                       # 成熟库选型与 R-01 ~ R-14 编号需求基线
├── DESIGN.md                             # 本文档（架构与关键技术决策）
├── settings.example.json                 # 应用设置示例模板（运行期个人 settings.json 与 fonts/ 被忽略）
│
├── dist/                                 # 构建输出目录（支持 file:// 双击 index.html 直接打开）
│   ├── index.html
│   ├── app.js                            # esbuild IIFE 单文件打包产物
│   ├── app.css
│   └── print.css
│
├── src/
│   ├── index.html                        # 应用主页面骨架（顶栏、工作空间横幅、标签栏、画布+面板、状态栏、打印视图）
│   ├── app.ts                            # 浏览器启动入口，挂载 window.TLCore 与 window.TL 调试/自动化桥
│   ├── styles/
│   │   ├── app.css                       # 主界面、画布、卡片、弹窗与亮色主题样式
│   │   └── print.css                     # @media print A4 大纲排版与分页样式
│   ├── core/                             # 纯 TypeScript 核心层（零 DOM 依赖，可在纯 Node 下直接运行）
│   │   ├── index.ts                      # 核心层统一导出入口
│   │   ├── constants.ts                  # 全局常量（FORMAT/VERSION=4/UNDO_LIMIT=100/COALESCE_MS=500/8 分支色等）
│   │   ├── model/
│   │   │   ├── types.ts                  # Project / ProjectContent / ViewState / TimelineNode / Axis / Page 等类型
│   │   │   ├── tree.ts                   # 显式栈树定位、遍历（docOrder/pageOrder）、防环检测与默认空白项目生成
│   │   │   └── schema.ts                 # valibot + 显式栈树完整性校验与 v4 规范化（normalizeProject）
│   │   ├── ops/
│   │   │   ├── nodes.ts                  # 节点增删改移、子树批量计算与悬空链接连带清理草稿操作
│   │   │   ├── pages-axes.ts             # 页面与时间轴增删改移草稿操作
│   │   │   ├── links-assets.ts           # 素材元数据、路径嵌入转换与失效链接修剪
│   │   │   └── clipboard.ts              # 剪贴板提取、原地复制与粘贴时 ID/内部链接/素材重映射
│   │   ├── store/
│   │   │   └── store.ts                  # Immer 增量补丁状态容器（500ms 合并、batch、保存点永久保留、浏览状态隔离）
│   │   ├── zip/
│   │   │   └── zip.ts                    # @zip.js/zip.js 封装（ZIP64 流式写出、BlobReader 随机访问、checkSignature CRC32）
│   │   ├── search/
│   │   │   └── search.ts                 # 多关键词跨字段搜索与权重排序
│   │   ├── paste/
│   │   │   └── parse-paste.ts            # 全局粘贴标记、URL/本地路径识别与缩进大纲树解析
│   │   ├── merge/
│   │   │   └── merge.ts                  # 三方结构合并（diffLines 行级对比、四类冲突检测与自动合并）
│   │   ├── markdown/
│   │   │   ├── index.ts                  # Markdown 模块导出
│   │   │   ├── slug.ts                   # GitHub 风格保留中文锚点（Slugger）与重名文件去重
│   │   │   ├── escape.ts                 # 正文/标题/链接无损转义、断链说明格式化与路径换算
│   │   │   ├── export.ts                 # 多粒度（单轴/单页/跨页）导出、范围外链接预检与范围扩展
│   │   │   └── import.ts                 # marked.lexer 词法解析、三级目录识别、跳级归挂与媒体重关联准备
│   │   ├── settings/
│   │   │   ├── settings.ts               # AppSettings v1 校验、四角色默认排版与字体清单管理（InvalidSettingsError）
│   │   │   └── shortcuts.ts              # 27 项可改绑快捷键定义、规范化、保留键与冲突校验
│   │   └── utils/
│   │       ├── id.ts                     # nanoid 定制字母表生成器
│   │       ├── format.ts                 # safeFileName、cnNum、MIME 推断、hasOwn / setOwn 原型污染防护
│   │       ├── color.ts                  # 8 色分支循环与 tint / shade 混色计算
│   │       └── bus.ts                    # 核心轻量事件总线（如 focus-node）
│   ├── platform/                         # 浏览器与本地持久化能力封装层
│   │   ├── fsio.ts                       # File System Access API 句柄管理、降级下载与 zip 包装载
│   │   ├── draft-db.ts                   # 基于 idb 的草稿库与写回前备份库（含旧记录兼容归一化）
│   │   └── workspace-db.ts               # 应用根目录句柄、settingsJson 与字体二进制的 IDB 只读启动缓存
│   └── ui/                               # 原生 DOM 表现层与交互控制器
│       ├── dom.ts                        # 安全 DOM/SVG 构建器（h / svgEl / clear，禁用 innerHTML）
│       ├── types.ts                      # UI 层共享接口（AssetRuntimeProvider / UiActionHooks / ToastApi 等）
│       ├── shell/                        # 应用外壳组件
│       │   ├── index.ts
│       │   ├── topbar-status.ts          # 顶栏控件状态同步、快捷键提示同步与底部状态栏拼接
│       │   ├── tabs.ts                   # 页面标签栏、新建/关闭与双击重命名
│       │   ├── toast.ts                  # 轻提示条（支持普通/警告时长与撤销/恢复等交互按钮）
│       │   ├── dialog.ts                 # 通用模态确认/提示框栈与焦点归还
│       │   ├── menu.ts                   # 上下文右键菜单与视口 8px 防溢出定位
│       │   └── search-modal.ts           # 全局搜索弹窗（Ctrl+K / Ctrl+F，全页/当前页切换与跳转）
│       ├── canvas/                       # 画布渲染与手势交互
│       │   ├── index.ts
│       │   ├── canvas-view.ts            # 画布总控、轴与未归类区渲染及选区同步
│       │   ├── node-card.ts              # 节点卡片 DOM 构建、O(1) patchNodeCard 单卡局部替换与 Alt 三向加号
│       │   ├── connectors.ts             # SVG 四种连接线路径生成与 ResizeObserver rAF 合帧重绘
│       │   ├── dnd.ts                    # 拖拽排序（25%/75% 判定）、防环校验与边缘 rAF 自动滚动
│       │   ├── rename.ts                 # detail>=2 双击就地改名与重绘前自动提交
│       │   └── zoom.ts                   # sizer + stage 缩放双层控制与 Alt+滚轮横向滚动
│       ├── panel/                        # 右侧属性面板与焦点保护
│       │   ├── index.ts
│       │   ├── panel.ts                  # 四态面板（项目/时间轴/单选节点/多选批量）
│       │   └── focus-keeper.ts           # 面板重建光标/滚动保留与折叠可见祖先 .typing-hint 浮标
│       ├── controller/                   # 应用协调与交互接线
│       │   ├── index.ts
│       │   ├── app-controller.ts         # 装配外壳/画布/面板、渲染流水线、分级删除确认与特性插槽
│       │   ├── asset-runtime.ts          # 运行期素材字节与 Object URL 缓存生命周期管理
│       │   ├── context-menus.ts          # 节点/轴/页面标签/空白画布四类右键菜单与节点链接剪贴板
│       │   ├── keyboard-paste.ts         # 全局快捷键分发、作用域隔离与五级 Ctrl+V 粘贴分流
│       │   └── navigation.ts             # 跨页展开定位（gotoNode/gotoAxis）与四类链接打开
│       └── features/                     # 第 4 阶段五大功能域插件
│           ├── install-features.ts       # 五大功能模块装配、生命周期接入与启动协调
│           ├── media/
│           │   ├── index.ts
│           │   ├── importer.ts           # 嵌入/仅路径二选一弹窗、200MB 提示、批量重关联与拖放导入
│           │   └── player.ts             # 图片缩放灯箱与音视频独立预览弹窗
│           ├── drafts/
│           │   ├── index.ts
│           │   ├── draft-session.ts      # 稳定 ID 双态草稿防抖落盘、串行写队列与启动恢复弹窗
│           │   ├── draft-list-modal.ts   # 草稿列表管理与备份一键恢复弹窗
│           │   └── draft-merge-modal.ts  # 带本地句柄草稿三方对比合并与写回备份弹窗
│           ├── markdown/
│           │   ├── index.ts
│           │   └── markdown-ui.ts        # Markdown 导出范围勾选/预检与导入向导弹窗
│           ├── print/
│           │   ├── index.ts
│           │   ├── print-view.ts         # 打印范围选择、A4 大纲 DOM 预览与 beforeprint 接管
│           │   └── png-canvas.ts         # 方案 A：Canvas 2D 两遍排版与自动降倍率 PNG 导出
│           └── settings/
│               ├── index.ts
│               ├── workspace.ts          # 应用根目录绑定、权限核验与 settings.json 保护性读写
│               ├── fonts-runtime.ts      # FontFace 字体加载、SHA-256 去重与四角色 CSS 变量实时生效
│               ├── settings-modal.ts     # 27 项快捷键改绑、字体库与四角色排版设置弹窗
│               └── help-modal.ts         # 5 分页全屏图文帮助与首次绑定自动引导
│
└── tests/
    ├── run-all.ts                        # 统一测试调度器（--list / --only / --section / --stress / --log）
    ├── TESTING.md                        # 最小选测指南与源文件→测试集映射表
    ├── harness/
    │   ├── cdp.ts                        # 纯 Node WebSocket + CDP 浏览器控制器（无 puppeteer）
    │   └── helpers.ts                    # PNG/PDF 解析、TestSuite --section 过滤与页面交互辅助
    ├── unit/                             # 纯 Node 单元测试（node:test，毫秒级执行）
    │   ├── unit-core-store.test.ts
    │   ├── unit-core-features.test.ts
    │   ├── unit-core-merge.test.ts
    │   ├── unit-zip.test.ts
    │   └── unit-markdown.test.ts
    └── e2e/                              # 11 套功能域浏览器 E2E 套件 + 1 套压力与性能边界套件
        ├── e2e-canvas.ts
        ├── e2e-editing.ts
        ├── e2e-dnd.ts
        ├── e2e-panel-focus.ts
        ├── e2e-a11y-search.ts
        ├── e2e-media-links.ts
        ├── e2e-io.ts
        ├── e2e-drafts-merge.ts
        ├── e2e-markdown.ts
        ├── e2e-print-png.ts
        ├── e2e-settings-help.ts
        └── stress.ts                     # 低频压力测试（fuzz / limits / perf）
```
