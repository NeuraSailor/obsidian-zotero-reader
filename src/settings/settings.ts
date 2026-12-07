import { App, PluginSettingTab } from "obsidian";

import { ModulesSection } from "settings/sections/modules-section";
import { ReaderSection } from "settings/sections/reader-section";
import { DEFAULT_SETTINGS } from "settings/types";

import type ZoteroReader from "main";
import type { SettingDefinitionItem } from "obsidian";
import type { SettingKey } from "settings/types";

/** Obsidian 1.13 declarative settings tab. */
export class ZoteroReaderSettingTab extends PluginSettingTab {
    plugin: ZoteroReader;

    constructor(app: App, plugin: ZoteroReader) {
        super(app, plugin);
        this.plugin = plugin;
        this.icon = "zotero-icon";
    }

    getSettingDefinitions(): SettingDefinitionItem<SettingKey>[] {
        return [
            {
                type: "page",
                name: "模块",
                items: new ModulesSection(this.plugin).getDefinitions(),
            },
            {
                type: "page",
                name: "PDF / EPUB / HTML 阅读器",
                items: new ReaderSection(this.plugin).getDefinitions(),
            },
        ];
    }

    getControlValue(key: string): unknown {
        if (!this.isSettingKey(key)) return undefined;
        return this.plugin.settings[key];
    }

    async setControlValue(key: string, value: unknown): Promise<void> {
        if (!this.isSettingKey(key)) {
            throw new Error(`Unknown Zotero Reader setting: ${key}`);
        }

        Reflect.set(this.plugin.settings, key, value);
        await this.plugin.saveSettings();
    }

    private isSettingKey(key: string): key is SettingKey {
        return Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key);
    }
}
