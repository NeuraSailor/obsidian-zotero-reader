# Zotero Reader (Obsidian plugin)

在 Obsidian 中用 **Zotero 官方阅读器引擎** 阅读与批注 vault 内的 PDF / EPUB / HTML 文件。

本插件从 [ZotFlow](https://github.com/duanxianpi/zotflow)（AGPL-3.0）提取而来，只保留
PDF 阅读与批注功能，剥离了全部 Zotero 集成（同步、文献笔记、引文、树视图等）。

## 功能

- PDF / EPUB / HTML 阅读：翻页、缩放、缩略图/大纲/批注侧栏、全文搜索、单双页、滚动模式
- 批注全类型：高亮、下划线、便签、文本框、手绘、区域截图，8 色 Zotero 调色板
- 批注标签（建议 = 已有批注标签 ∪ vault 标签）、评论（嵌入式 Markdown 编辑器）
- 批注存储为 PDF 同目录的 `.zf.json` sidecar —— **与 ZotFlow 格式、路径规则完全相同，
  已有的 ZotFlow 批注文件可直接读取**（图片批注 PNG 同样导出到 `Source/Images`）
- 阅读进度 / 主题记忆（页码、缩放、滚动位置、亮暗主题），文件重命名时 sidecar 与进度自动迁移
- 主题跟随 Obsidian（含亮暗切换、"Theme" 模式克隆 Obsidian 配色）
- 批注拖拽/复制为 `[[文件#page=N#annotation=...]]` 链接，点击直达批注位置

### Markdown 批注（原生阅读模式）

- **架构**：md 不进引擎 iframe——内容不动，就在 Obsidian 自己的阅读模式里，把 Zotero 阅
  读器式的工具栏、批注层和批注侧栏「挂」上去。同一文档、同一套样式，主题 / snippets /
  Style Settings 对预览的增强全部自动生效
- **入口**：任意 md 文件切到阅读模式（Ctrl+E）即获得批注能力。工具栏（阅读视图顶部）：
  最左是**侧栏开关**，其后是高亮 / 下划线 / 便签 / 区域四个工具与颜色下拉（引擎的 20px
  原图标与顺序），最右是「显示/隐藏批注」。命令「在阅读模式下批注当前 Markdown 文件」
  与文件右键「在阅读模式下批注」一键切阅读模式并打开侧栏；命令「打开/关闭批注面板」、
  功能区图标同效
- **侧栏（照引擎的内置左侧栏）**：阅读视图内嵌的面板，打开时正文右移。40px 顶栏是两个
  标签页——批注 / 大纲——与折叠式搜索框（聚焦展开，随标签页切换占位与筛选对象）。批注
  页是文档顺序的批注卡片，底部过滤条（多于一种颜色或存在标签时出现，点选筛）。大纲页是
  笔记标题树（缩进、可折叠、点击跳转），**滚动阅读时高亮当前标题并让它保持在可见处**
  （Dynamic Outline 的跟随行为）、筛选时展开命中路径并把仅因子孙命中的祖先置灰、双击
  标签页全展开/全折叠。宽度默认 240px、拖右边缘 180px~视图一半、记住；窄窗格（正文不足
  320px）时改为浮层 + 遮罩，点遮罩关闭；「有批注的笔记默认打开、没批注的不打开」——一旦
  手动开关过，所有阅读视图沿用该选择。**侧栏打开时，点文中批注只在侧栏选中对应卡片并
  展开（不弹小窗）**；侧栏关闭时才弹文中批注弹窗（与引擎一致）
- **卡片状态（与引擎逐条一致）**：未选中的卡片只有类型图标 / 位置 / ⋯ / 彩色引用条；
  评论与标签行只在该批注被**单选**时出现（评论直接是可编辑输入框，失焦保存），或该批注
  本就有评论 / 标签时露出只读内容——点未选中卡片的评论即选中它；多选只高亮、不展开
- **批注类型**：高亮 / 下划线（选中文字弹 8 色 Zotero 调色板 + 高亮/下划线切换）、便签
  （点击落点贴图标，弹聚焦评论框，可拖拽换锚）、区域截图（拖框生成，快照用 Electron
  `capturePage` 抓合成器原生像素，存到设置的批注图片文件夹 `<id>.png`）；点击 / 右键有
  改色、转换为高亮/下划线、标签、删除
- **锚定**：文本批注 = 节内行号提示 + 规范化引文 + 字符偏移（每节一段）；便签 / 区域 =
  块签名 + 块内比例坐标。Obsidian 对 HTML 未变的节直接复用、不重跑后处理器——控制器在
  每次同步时对照渲染器的节列表更新行号提示，所以上方插行 / 删行后批注仍贴合原文；模糊
  匹配只在提示所在节内进行，其余位置必须精确，避免重复文字被画到别处。找不到位置的批注
  留在 sidecar 并在侧栏置灰；**旧版（DOM 选择器）锚点无法迁移，打开时直接从 sidecar
  删除**；同名 PDF 共享同一 sidecar 时，页面坐标（pageIndex）的批注原样透传、不由本
  插件读取或改动
- 已知限制：文本框 / 手绘 / 引用文字改写尚未实现；块锚（便签、区域）不跟随被移动的块；
  节行号的实时更新依赖阅读器内部（`previewMode.renderer`），内部不可达时退化为只按
  坐标重绘（滚动 / 缩放照常）

### 模块与开关

插件分成两个可独立开关的模块（设置 → 模块）：

- **PDF / EPUB / HTML 阅读器**：接管 `pdf`/`epub`/`html` 的打开方式。关掉后插件不再接管，
  PDF 交回 Obsidian 自带的查看器（已打开的标签页保持不变），epub/html 不再有内置查看器。
- **Markdown 阅读器批注**：在 Obsidian 的阅读模式里提供批注层。关掉后阅读视图恢复原样、
  管理器连同所有视图的工具栏/侧栏/弹层一起卸下；重新打开即恢复。

Markdown 模块内部还可以逐项开关（同样是即时生效）：

| 开关 | 关掉之后 |
| --- | --- |
| 阅读视图工具栏 | 阅读视图顶部不再有工具栏（侧栏仍可由命令/功能区图标打开） |
| 批注侧栏 | 不建侧栏，工具栏的侧栏开关与「打开/关闭批注面板」命令一并停用 |
| 侧栏中的大纲 | 侧栏只有「批注」一页 |
| 选中文字弹调色板 | 选中文字不再弹调色板；工具栏的高亮/下划线工具照常可用 |
| 文中批注弹窗 | 点文中批注只选中；评论与标签在侧栏卡片里编辑 |
| 便签与区域工具 | 工具栏不再有便签/区域按钮，对应命令与热键停用 |

组件的选择在建控制器时生效：改开关会重建各阅读视图的批注层（不重载插件）。

### 性能

- 阅读模式滚动时只在**节集合或布局变化**时重画：每个节的文字矩形只测一次（按宽度/位置/
  高度校验缓存），纯滚动不构造 Range、不测文字，只移动弹窗与大纲高亮。
- 启动时接管视图里**已经渲染**的节（不再整篇重渲染），懒渲染出来的节照常经后处理器登记。
- 大纲只在它的页签可见时重建；笔记标题变动才刷新。
- 实测（真实 Obsidian、80 段笔记、10 条批注、整篇上下滚动一轮 82 次同步）：平均 0.29ms、
  中位 0.3ms、峰值 1.1ms 每次同步。

## 安装

未上架官方社区插件市场，两种方式：

- **BRAT**：安装 BRAT 插件 → `Brat: Add beta plugin` → 填 `NeuraSailor/obsidian-zotero-reader`
- **手动**：从 [Releases](https://github.com/NeuraSailor/obsidian-zotero-reader/releases) 下载
  `main.js`、`manifest.json`、`styles.css`，放入 `<vault>/.obsidian/plugins/zotero-reader/`，在设置里启用

## 使用

1. 禁用 ZotFlow（两者都会接管 pdf/epub/html 扩展名，同时启用会冲突）
2. 启用本插件，点击 vault 内任意 PDF 即可在 Zotero 阅读器中打开

## 构建开发

```bash
npm install
npm run build          # tsc 类型检查 + esbuild 产出 main.js
npm test               # 单元测试：锚定（引文 / 模糊匹配 / 块签名）+ sidecar 读写
npm run verify:i18n    # 校验中文 UI 字符串在压缩后存活（发布门禁）
npm run build:harness  # 构建浏览器回归页到 scripts/harness/dist/
npm run serve:harness  # 在 127.0.0.1:8765 提供回归页
```

### 源码结构

```
src/
  main.ts                     插件入口：命令/图标/扩展名接管/sidecar 更名删除
  data/
    local-data-manager.ts     .zf.json sidecar 读写 + 批注内存缓存（引擎视图与原生 md 共用）
  settings/
    sections/modules-section.ts 模块与组件开关
  markdown/
    anchor.ts                 锚定原语：引文定位（节内模糊 / 全篇精确）/ 块签名 / 颜色表
    annotation-store.ts       每文件一份的批注状态：锚解析、行号提示确认、sidecar 读写
    annotation-controller.ts  控制器：批注状态唯一所有者（生命周期/事件/绘制/提交管线）
    annotation-sidebar.ts     阅读视图内嵌的批注侧栏（卡片 / 搜索 / 过滤条 / 卡片状态机）
    annotation-manager.ts     按视图挂载控制器的 workspace 管理器
    annotation-floating.ts    选区调色板 + 批注弹窗 + 浮动定位（引擎定位算法）
    reader-toolbar.ts         阅读视图工具栏（侧栏开关 / 工具 / 颜色下拉 / 显示开关）
    tag-row.ts                标签行 + 内联编辑（弹窗与侧栏卡片共用）
    annotation-shared.ts      常量/偏好/引擎图标/拖拽骨架/日志助手
    area-capture.ts           区域截图服务（Electron capturePage 原生像素 + 降采样）
  ui/
    reader/                   引擎 iframe 视图（pdf/epub/html）：local-view / bridge
    editor/ modals/           嵌入式 Markdown 编辑器 / 标签编辑弹窗
  services/ settings/ bundle-assets/ utils/ types/
```

### 回归测试

- `npm test`：单元测试（`scripts/anchor.test.mjs`、`scripts/store.test.mjs`）。
- 浏览器回归页（32 个场景：锚定几何 / 惰性渲染重挂 / 插行删行跟随 / 重复文字 / 侧栏
  布局（开关、拖宽、窄窗格浮层、自动打开）/ 卡片状态机 / 弹窗 / 区域快照 / 旧锚点丢弃）：

  ```bash
  npm run build:harness && npm run serve:harness
  # 打开 http://127.0.0.1:8765/scripts/harness/dist/index.html
  # 控制台：await harness.run()
  ```

  页面用真实 `app.css`、vault 的 snippets 与外观设置渲染成用户自己的 Obsidian 样子；
  无帧可画的窗口（应用在后台、面板收起）用定时器兜底驱动，套件不会因此挂起。
- `scripts/verify-zh.cjs`：`npm run build` 后运行，确认中文串未被压缩转义破坏。

阅读器引擎（`reader/reader/build/obsidian/`）为预构建产物，来源与重建方法见
[reader/README.md](reader/README.md)；常规开发无需重建。

## 许可证

AGPL-3.0（继承自 ZotFlow 与 Zotero Reader 引擎，见 [LICENSE](LICENSE)）。
公开发布本插件时须以同许可证提供源码。
