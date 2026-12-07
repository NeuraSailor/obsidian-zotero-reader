# Zotero Reader for Obsidian

**把 Zotero 那套最理想的批注方式，完整地带进 Obsidian。**

读文献时，Zotero 的批注体验一直是标杆：划选即批、八色调色板、评论与标签、侧栏统一管理、
随时回到原文。这个插件在 Obsidian 里复刻了这一切——用 Zotero 官方阅读器引擎批注
**PDF / EPUB / HTML**，更重要的是，把**同一套批注带给了 Markdown 笔记的阅读模式**：
你的笔记不再是只能看不能划的文本，而是可以像文献一样高亮、下划线、贴便签、写评论。

| Markdown 阅读模式批注 | PDF 阅读器批注 |
| --- | --- |
| ![Markdown 批注](screenshots/markdown-annotations.png) | ![PDF 批注](screenshots/pdf-reader.png) |

## 与其他批注插件的两点不同

> **① 原文零侵入。** 批注**不写入笔记正文**——不插脚注符号、不加 HTML 标记、不留任何
> 痕迹。笔记源文件永远保持原样：编辑视图里看不到批注，导出、字数统计、其他插件完全
> 不受影响。批注数据只存在旁边的 `.zf.json` 文件里，随时可以整体删除或迁移。
>
> **② 打开阅读模式即用。** 不把笔记装进插件自己的渲染视图——就是你每天在用的
> Obsidian 原生阅读模式，切过去就能批。打开即渲染、没有额外等待，主题、CSS 片段、
> 图片、公式、嵌入式笔记的显示与编辑器里完全一致。

## Markdown 批注：像批文献一样批笔记

打开任意笔记的阅读模式，顶部出现 Zotero 式工具栏，左侧出现批注侧栏。
一段动图走完整个流程——选中文字、点色高亮、点击批注写评论、侧栏汇总、大纲跟随：

![Markdown 批注完整流程：选中文字 → 点色高亮 → 点击批注写评论 → 侧栏汇总 → 大纲跟随与跳转](screenshots/demo.gif)

**选中即批。** 划选一段文字，Zotero 的 8 色调色板就地弹出，点一下颜色即完成高亮，
或切到下划线；工具栏里也可以先选好工具再划选。

![选中文字弹出调色板](screenshots/selection-palette.png)

**点开即改。** 点击文中任意批注，弹出批注窗：写评论、加标签、改颜色、一键删除。

![批注弹窗](screenshots/annotation-popup.png)

**侧栏管理。** 左侧栏按文档顺序列出所有批注：引文、评论、标签、位置一目了然，
支持搜索、按颜色/标签过滤、点击跳转原文。选中文中的批注，侧栏卡片同步高亮；
点侧栏卡片，正文滚到对应位置。评论与标签直接在卡片上编辑。

**便签与区域。** 便签工具在任意段落贴一张便签（可拖拽换锚）；区域工具框选一段内容，
自动生成像素级截图批注。

**大纲导航。** 侧栏的「大纲」页列出笔记的标题树，滚动阅读时自动高亮当前所在章节，
点击标题即可跳转。

![大纲跟随](screenshots/outline.png)

**锚定稳定。** 批注锚定在原文内容上，而不是页面坐标：在批注上方增删段落、改写句子之后，
高亮依然贴在原来的文字上；实在找不到位置的批注会保留并置灰提示，不会凭空消失或画错地方。

**性能。** 滚动阅读时批注层只做平移，不重新测量文字（实测每次同步平均 0.3ms），
长文阅读没有可感知的卡顿。

## PDF / EPUB / HTML：Zotero 引擎原生批注

PDF、EPUB、HTML 由 Zotero 官方阅读器引擎（AGPL-3.0）打开，支持高亮、下划线、
便签、文字、区域截图与手绘，页面批注集中在引擎自带的侧栏里管理，
阅读进度、缩放与主题按文件记忆。

## 模块开关

两个模块都可以在「设置 → 模块」里独立开关，即时生效：

- **PDF / EPUB / HTML 阅读器**：关闭后插件不再接管这些扩展名，PDF 交回 Obsidian 自带查看器
- **Markdown 阅读器批注**：关闭后阅读视图完全恢复原样

Markdown 模块内部还能逐项开关：工具栏、批注侧栏、大纲、选中调色板、批注弹窗、
便签与区域工具——只要你需要的那部分。

## 安装

未上架官方社区插件市场：

- **BRAT**：安装 BRAT → `Brat: Add beta plugin` → `NeuraSailor/obsidian-zotero-reader`
- **手动**：从 [Releases](https://github.com/NeuraSailor/obsidian-zotero-reader/releases)
  下载 `main.js`、`manifest.json`、`styles.css`，放入 `<vault>/.obsidian/plugins/zotero-reader/` 并启用

## 使用注意

- 与 ZotFlow 同时启用会冲突（都在接管 pdf/epub/html），二选一
- Markdown 批注存在笔记旁的 `.zf.json` 文件里，与 ZotFlow / Zotero 引擎格式相同、互相可读；
  区域截图另存一份 PNG 到「批注图片文件夹」（默认 `Source/Images`）

## 开发

```bash
npm install
npm run build         # 类型检查 + 打包 main.js
npm test              # 单元测试（锚定 / sidecar 读写）
npm run verify:i18n   # 中文文案检查
npm run build:harness && npm run serve:harness   # 浏览器回归页（34 个场景）
```

## 设计参考与致谢

- **[ZotFlow](https://github.com/duanxianpi/zotflow)**（AGPL-3.0）——
  本插件的提取来源：PDF / EPUB / HTML 阅读器的引擎接入方式、`.zf.json` 批注存储
  与文件管理都沿用它的设计，已有的 ZotFlow 批注文件可直接使用。
- **[Zotero](https://www.zotero.org/) 官方阅读器引擎**（AGPL-3.0）——
  批注体验的还原基准：工具栏、选中调色板、批注弹窗、侧栏卡片与评论/标签交互，
  Markdown 端按引擎源码逐项重写，视觉与操作和 Zotero 保持一致。
- **[Dynamic Outline](https://github.com/theopavlove/obsidian-dynamic-outline)**
  （Obsidian 社区插件）——侧栏「大纲」页的交互参考：标题树随滚动高亮当前章节、
  始终保持在可见范围内、点击标题直接跳转。

## 许可证

本项目延续 [AGPL-3.0](LICENSE) 协议（继承自 ZotFlow 与 Zotero Reader 引擎），
修改版发布时须同样开源并提供源码。
