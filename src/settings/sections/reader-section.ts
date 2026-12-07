import { services } from "services/services";

import type ZoteroReader from "main";
import type { SettingDefinitionItem } from "obsidian";
import type { SettingKey } from "settings/types";

/** Declarative settings for reader integration, behavior, and appearance. */
export class ReaderSection {
    constructor(private readonly plugin: ZoteroReader) {}

    getDefinitions(): SettingDefinitionItem<SettingKey>[] {
        return [
            {
                type: "group",
                heading: "集成",
                items: [
                    {
                        name: "接管 PDF/EPUB/HTML 查看器",
                        desc: "用 Zotero 阅读器接管 PDF/EPUB/HTML 文件的打开方式；关闭后 PDF 交回 Obsidian 自带的查看器。立即生效，已打开的标签页保持不变。",
                        control: {
                            type: "toggle",
                            key: "overwriteViewer",
                        },
                    },
                ],
            },
            {
                type: "group",
                heading: "批注工具",
                items: [
                    {
                        name: "每次使用后自动关闭笔记、文本和图片批注工具",
                        desc: "启用后，创建便签/文本/图片批注时会自动切回指针工具。",
                        control: {
                            type: "toggle",
                            key: "autoDisableNoteImageTextTools",
                        },
                    },
                    {
                        name: "批注图片文件夹",
                        desc: "图片/手绘批注导出为 PNG 文件的文件夹，文件名为批注 ID。",
                        control: {
                            type: "text",
                            key: "annotationImageFolder",
                            placeholder: "Source/Images",
                        },
                    },
                    {
                        name: "批注数据文件夹",
                        desc: '存放 .zf.json 批注文件的文件夹（与 ZotFlow 格式相同，已有批注文件可直接使用）。留空则保存在 PDF 同目录，如 "Papers/paper.zf.json"。',
                        control: {
                            type: "text",
                            key: "localSidecarFolder",
                            placeholder: "",
                        },
                    },
                ],
            },
            {
                type: "group",
                heading: "外观",
                items: [
                    {
                        name: "电子书字体",
                        desc: "EPUB 文档的自定义字体。留空使用书籍自带字体。此说明文字会以所选字体实时预览。需重启阅读器生效。",
                        render: (setting) => {
                            setting.addText((text) => {
                                text.setPlaceholder("例如：Georgia, serif")
                                    .setValue(
                                        this.plugin.settings.epubFontFamily,
                                    )
                                    .onChange(async (value) => {
                                        this.plugin.settings.epubFontFamily =
                                            value;
                                        setting.descEl.style.fontFamily =
                                            value || "";
                                        await this.plugin.saveSettings();
                                    });
                            });
                            setting.descEl.style.fontFamily =
                                this.plugin.settings.epubFontFamily || "";
                        },
                    },
                    {
                        name: "阅读器界面配色方案",
                        desc: "Zotero 阅读器界面的配色方案。",
                        control: {
                            type: "dropdown",
                            key: "readerColorScheme",
                            options: {
                                light: "浅色",
                                dark: "深色",
                                obsidian: "跟随 Obsidian 配色",
                                "obsidian-theme": "跟随 Obsidian 主题配色",
                            },
                        },
                    },
                    {
                        name: "浅色模式默认阅读主题",
                        desc: "阅读器处于浅色模式时的默认阅读主题。",
                        control: {
                            type: "dropdown",
                            key: "defaultLightTheme",
                            options: this.getThemeOptions(false),
                        },
                    },
                    {
                        name: "深色模式默认阅读主题",
                        desc: "阅读器处于深色模式时的默认阅读主题。",
                        control: {
                            type: "dropdown",
                            key: "defaultDarkTheme",
                            options: this.getThemeOptions(true),
                        },
                    },
                ],
            },
        ];
    }

    private getThemeOptions(includeObsidian: boolean): Record<string, string> {
        const options: [string, string][] = [
            ["original_fallback", "原始"],
            ["dark", "深色"],
            ["snow", "雪白"],
            ["sepia", "羊皮纸"],
        ];
        if (includeObsidian) options.push(["obsidian", "Obsidian"]);
        for (const theme of services.viewStateService.getCustomThemes()) {
            options.push([theme.id, theme.label]);
        }
        return Object.fromEntries(options);
    }
}
