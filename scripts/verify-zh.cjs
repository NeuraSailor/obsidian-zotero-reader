// Release gate: check that Chinese UI strings survive esbuild escaping
// (minify defaults to ascii charset, so non-ASCII becomes \uXXXX).
// Run via `npm run verify:i18n` after every production build.
const fs = require("fs");
const path = require("path");

const raw = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

// Decode every \uXXXX and \xXX escape in the bundle (esbuild uses the short
// \xNN form for Latin-1 code points like "·").
const decoded = raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
        String.fromCharCode(parseInt(h, 16)),
    )
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) =>
        String.fromCharCode(parseInt(h, 16)),
    );

const expected = [
    "编辑标签",
    "输入标签并按回车",
    "暂无标签",
    "正在加载",
    "Zotero 阅读器加载失败",
    "保存标签失败",
    "未找到批注",
    "无法加载批注",
    "接管 PDF/EPUB/HTML 查看器",
    "跟随 Obsidian 主题配色",
    "批注数据文件夹",
    // Native markdown annotations: commands and entry points
    "批注面板",
    "打开/关闭批注面板",
    "在阅读模式下批注当前 Markdown 文件",
    "在阅读模式下批注",
    "高亮工具：选中文字直接高亮",
    "下划线工具：选中文字直接加下划线",
    "便签工具：点击位置贴便签",
    "区域工具：拖拽框选区域",
    // Reader toolbar
    "选择颜色",
    "高亮文本",
    "给文本加下划线",
    "便签",
    "选择区域",
    "显示批注",
    "隐藏批注",
    "批注侧栏",
    "显示批注侧栏",
    "隐藏批注侧栏",
    // Modules and their switches
    "模块",
    "阅读器模块",
    "PDF / EPUB / HTML 阅读器",
    "Markdown 阅读器批注",
    "Markdown 批注的组件",
    "阅读视图工具栏",
    "批注侧栏",
    "侧栏中的大纲",
    "选中文字弹调色板",
    "文中批注弹窗",
    "便签与区域工具",
    // Annotation popup / card
    "位置",
    "批注菜单",
    "添加评论…",
    "修改于 ",
    "添加标签…",
    "输入标签…",
    "管理标签",
    "未找到该批注在原文中的位置",
    "未能定位该批注在原文中的位置",
    // Annotation menu
    "转换为下划线",
    "转换为高亮",
    "编辑标签…",
    "删除批注",
    " 条批注",
    // Annotations sidebar
    "搜索批注…",
    "清除",
    "创建批注后，会显示在这里。",
    "没有符合条件的批注。",
    // Outline pane
    "大纲",
    "搜索大纲…",
    "搜索大纲",
    "本文没有标题。",
    // Area snapshots
    "区域截图",
    "正在读取截图…",
    "区域截图失败：",
    "区域尺寸无效",
    "当前环境不支持区域截图（仅桌面端）",
    "截图内容为空",
    "[ZR] 无法加载批注",
    "[ZR] 无法保存批注",
];

let missing = 0;
for (const k of expected) {
    const ok = decoded.includes(k);
    if (!ok) missing++;
    console.log((ok ? "OK   " : "MISS ") + k);
}

// Strings of retired designs must be gone for good.
const staleStrings = [
    "Failed to load Zotero Reader",
    "Annotation not found.",
    "Add a tag and press Enter",
    "No tags yet.",
    // Retired first-generation markdown annotation UI
    "便签工具：点击段落贴便签",
    "便签：贴到选中文字所在段落",
    "框选批注工具：圈选区域生成截图",
    "框选批注：圈选区域生成截图",
    "框选批注工具：拖拽框选区域",
    "框选批注：拖拽框选区域",
    "正在生成截图…",
    "区域截图失败（详见控制台）",
    "区域锚点未解析",
    "区域几何缺失，无法生成截图",
    "框选几何已丢失",
    "多选批注",
    "删除此批注",
    "此操作不可撤销",
    "暂无批注。选中文字并选择颜色即可创建。",
    // Retired iframe-md entry points
    "在 Zotero 阅读器中打开当前 Markdown 文件",
    "在 Markdown 编辑器中打开当前文件",
    "正在刷新",
    // Retired right-dock annotations pane
    "在阅读模式下打开一个 Markdown 文件，选中文字即可批注。",
];
for (const k of staleStrings) {
    if (decoded.includes(k)) {
        missing++;
        console.log("STALE (old string still present): " + k);
    }
}

process.exit(missing ? 1 : 0);
