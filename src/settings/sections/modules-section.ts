import type ZoteroReader from "main";
import type { SettingDefinitionItem } from "obsidian";
import type { SettingKey } from "settings/types";

/**
 * Module switches: which readers this plugin provides, and which parts of
 * the Markdown annotation layer are built. Every switch takes effect at once
 * (the plugin restarts the affected module); only the reader ribbon icon and
 * commands of a disabled module disappear from the UI.
 */
export class ModulesSection {
    constructor(private readonly plugin: ZoteroReader) {}

    getDefinitions(): SettingDefinitionItem<SettingKey>[] {
        return [
            {
                type: "group",
                heading: "阅读器模块",
                items: [
                    {
                        name: "PDF / EPUB / HTML 阅读器",
                        desc: "用 Zotero 阅读器打开 PDF/EPUB/HTML。关闭后插件不再接管这些扩展名：PDF 交回 Obsidian 自带的查看器，已打开的标签页保持不变。",
                        control: {
                            type: "toggle",
                            key: "enablePdfReader",
                        },
                    },
                    {
                        name: "Markdown 阅读器批注",
                        desc: "在 Obsidian 的阅读模式里提供 Zotero 式批注（工具栏、批注侧栏、弹窗）。关闭后阅读视图恢复原样。",
                        control: {
                            type: "toggle",
                            key: "enableMarkdownAnnotations",
                        },
                    },
                ],
            },
            {
                type: "group",
                heading: "Markdown 批注的组件",
                items: [
                    {
                        name: "阅读视图工具栏",
                        desc: "阅读视图顶部的工具栏（侧栏开关、高亮/下划线/便签/区域工具、颜色下拉、显示批注）。",
                        control: {
                            type: "toggle",
                            key: "markdownToolbar",
                        },
                    },
                    {
                        name: "批注侧栏",
                        desc: "阅读视图内嵌的批注侧栏（批注卡片、搜索、颜色/标签过滤）。关闭后工具栏的侧栏开关与「打开/关闭批注面板」命令一并停用。",
                        control: {
                            type: "toggle",
                            key: "markdownSidebar",
                        },
                    },
                    {
                        name: "侧栏中的大纲",
                        desc: "侧栏的「大纲」标签页：标题树、滚动跟随、点击跳转。关闭后侧栏只显示批注。",
                        control: {
                            type: "toggle",
                            key: "markdownOutline",
                        },
                    },
                    {
                        name: "选中文字弹调色板",
                        desc: "在阅读视图里选中文字时，弹出 Zotero 的 8 色调色板与高亮/下划线切换。关闭后仍可用工具栏工具直接高亮。",
                        control: {
                            type: "toggle",
                            key: "markdownPalette",
                        },
                    },
                    {
                        name: "文中批注弹窗",
                        desc: "点文中的批注弹出批注窗（评论、标签、改色、删除）。关闭后点击只选中批注；批注侧栏开着时评论与标签仍在侧栏卡片里编辑。",
                        control: {
                            type: "toggle",
                            key: "markdownPopup",
                        },
                    },
                    {
                        name: "便签与区域工具",
                        desc: "工具栏的便签/区域按钮，以及「便签工具」「区域工具」两个命令。",
                        control: {
                            type: "toggle",
                            key: "markdownNoteArea",
                        },
                    },
                ],
            },
        ];
    }
}
