import {
    addIcon,
    MarkdownView,
    Plugin,
    TAbstractFile,
    TFile,
} from "obsidian";
import { revokeBlobUrls } from "bundle-assets/inline-assets";
import { services } from "services/services";
import { LocalReaderView, READER_VIEW_TYPE } from "ui/reader/local-view";
import { NativeAnnotationManager } from "markdown/annotation-manager";
import { ZoteroReaderSettingTab } from "settings/settings";
import {
    DEFAULT_SETTINGS,
    markdownFeaturesOf,
    type ZoteroReaderSettings,
    type ZoteroReaderPluginData,
} from "settings/types";
import { renameFile, deleteFile } from "utils/file";
import { getLocalSidecarPath } from "utils/utils";

/**
 * Vault file extensions claimed via `registerExtensions` (overrides the
 * built-in viewers). Markdown is deliberately absent — claiming it would
 * replace Obsidian's editor; it opens via command / file menu instead.
 */
const TAKEOVER_EXTENSIONS = ["pdf", "epub", "html"];

/** Extensions whose `.zf.json` sidecars are tracked for rename/delete. */
const SIDECAR_EXTENSIONS = [...TAKEOVER_EXTENSIONS, "md"];

export default class ZoteroReader extends Plugin {
    settings: ZoteroReaderSettings;
    /** Native reading-mode annotation layer (one controller per view). */
    nativeAnnotations?: NativeAnnotationManager;

    private zoteroReaderSettingTab?: ZoteroReaderSettingTab;
    private ribbonEl?: HTMLElement;
    /** What the runtime currently reflects (module switches and features). */
    private modulesSignature = "";
    private featuresSignature = "";

    async onload() {
        // View states / custom themes load straight into ViewStateService —
        // it is their single owner (main.ts only feeds settings).
        const { viewStates, customThemes } = await this.loadSettings();

        // Initialize local services
        services.initialize(this, this.settings);
        services.viewStateService.setViewStates(viewStates);
        services.viewStateService.setCustomThemes(customThemes);

        // Add Icons
        this.addIcons();

        // A saved workspace may reference the reader view: it is always
        // registered. Whether it *opens* files is the module's switch.
        this.registerView(READER_VIEW_TYPE, (leaf) => new LocalReaderView(leaf));

        this.registerCommands();
        this.registerFileMenu();
        this.registerVaultEvents();

        // Earlier versions kept the annotations in a right-dock pane. A
        // workspace that still has it saved gets it removed.
        this.app.workspace.onLayoutReady(() => {
            for (const leaf of this.app.workspace.getLeavesOfType("zr-annotation-sidebar")) {
                leaf.detach();
            }
        });

        this.zoteroReaderSettingTab = new ZoteroReaderSettingTab(
            this.app,
            this,
        );
        this.addSettingTab(this.zoteroReaderSettingTab);

        // Start what the module switches ask for.
        this.applyModules();
    }

    onunload() {
        this.nativeAnnotations?.destroy();
        this.nativeAnnotations = undefined;
        this.ribbonEl?.remove();
        this.ribbonEl = undefined;
        services.viewStateService.flushViewStateSave();
        services.readerDocumentCache.dispose();
        revokeBlobUrls();
    }

    /* ================================================================ */
    /*  Modules                                                          */
    /* ================================================================ */

    /**
     * Start or stop the module the settings ask for. Called at load and from
     * the settings tab; it only acts when the switches (or the Markdown
     * features, which need fresh controllers) changed.
     */
    applyModules(): void {
        const features = markdownFeaturesOf(this.settings);
        const featuresSignature = JSON.stringify(features);
        const signature = JSON.stringify([
            this.settings.enablePdfReader,
            this.settings.overwriteViewer,
            this.settings.enableMarkdownAnnotations,
            featuresSignature,
        ]);
        if (signature === this.modulesSignature) return;
        const featuresChanged = featuresSignature !== this.featuresSignature;
        this.modulesSignature = signature;
        this.featuresSignature = featuresSignature;
        this.applyPdfReader();
        // Components are chosen when a controller is built: rebuild them.
        if (featuresChanged) this.nativeAnnotations?.restartViews();
        this.applyMarkdownAnnotations();
        this.applyRibbonIcon();
    }

    /**
     * The PDF/EPUB/HTML reader module: its file takeover, on or off. Off, the
     * plugin lets go of the extensions and hands pdf (the only format
     * Obsidian opens itself) back to the built-in viewer — its view type is
     * "pdf"; epub/html have no built-in viewer.
     */
    private applyPdfReader(): void {
        try {
            if (this.settings.enablePdfReader) {
                if (this.settings.overwriteViewer) {
                    this.app.viewRegistry.unregisterExtensions(
                        TAKEOVER_EXTENSIONS,
                    );
                }
                this.registerExtensions(TAKEOVER_EXTENSIONS, READER_VIEW_TYPE);
            } else {
                this.app.viewRegistry.unregisterExtensions(TAKEOVER_EXTENSIONS);
                this.registerExtensions(["pdf"], "pdf");
            }
        } catch (error) {
            services.logService.error(
                `Could not switch the reader for '${TAKEOVER_EXTENSIONS.join(", ")}'`,
                "Main",
                error,
            );
        }
    }

    /** The Markdown annotation module: one manager for every reading view. */
    private applyMarkdownAnnotations(): void {
        if (this.settings.enableMarkdownAnnotations) {
            if (this.nativeAnnotations) return;
            // Markdown annotates Obsidian's own reading mode — no iframe, the
            // document and its styles stay native by construction. The
            // annotations sidebar is a pane inside that reading view.
            this.nativeAnnotations = new NativeAnnotationManager(this);
            this.nativeAnnotations.start();
            return;
        }
        this.nativeAnnotations?.destroy();
        this.nativeAnnotations = undefined;
    }

    private applyRibbonIcon(): void {
        const on = this.settings.enableMarkdownAnnotations;
        if (on && !this.ribbonEl) {
            this.ribbonEl = this.addRibbonIcon(
                "zotero-highlight",
                "批注面板",
                () => this.toggleAnnotationSidebar(),
            );
        } else if (!on && this.ribbonEl) {
            this.ribbonEl.remove();
            this.ribbonEl = undefined;
        }
    }

    /** The Markdown module is on (commands and menus are hidden without it). */
    private markdownEnabled(): boolean {
        return !!this.nativeAnnotations;
    }

    /* ================================================================ */
    /*  Commands and menus                                               */
    /* ================================================================ */

    private registerCommands(): void {
        this.addCommand({
            id: "toggle-annotation-sidebar",
            name: "打开/关闭批注面板",
            checkCallback: (checking) => {
                if (!this.markdownEnabled() || !services.settings.markdownSidebar) {
                    return false;
                }
                if (!checking) this.toggleAnnotationSidebar();
                return true;
            },
        });

        this.addCommand({
            id: "annotate-current-file",
            name: "在阅读模式下批注当前 Markdown 文件",
            checkCallback: (checking) => {
                if (!this.markdownEnabled()) return false;
                const leaf = this.app.workspace.activeLeaf;
                if (!(leaf?.view instanceof MarkdownView)) return false;
                const file = leaf.view.file;
                if (!file || file.extension.toLowerCase() !== "md") {
                    return false;
                }
                if (!checking) {
                    if (leaf.view.getMode() !== "preview") {
                        void leaf.setViewState({
                            type: "markdown",
                            state: { file: file.path, mode: "preview" },
                            active: true,
                        });
                    }
                    this.toggleAnnotationSidebar(true);
                }
                return true;
            },
        });

        // The annotation tools of the reader toolbar, for hotkeys.
        for (const [id, name, tool, feature] of [
            ["highlight", "高亮工具：选中文字直接高亮", "highlight", () => true],
            ["underline", "下划线工具：选中文字直接加下划线", "underline", () => true],
            [
                "note",
                "便签工具：点击位置贴便签",
                "note",
                () => services.settings.markdownNoteArea,
            ],
            [
                "area",
                "区域工具：拖拽框选区域",
                "area",
                () => services.settings.markdownNoteArea,
            ],
        ] as const) {
            this.addCommand({
                id: `toggle-${id}-tool`,
                name,
                checkCallback: (checking) => {
                    if (!this.markdownEnabled() || !feature()) return false;
                    const controller =
                        this.nativeAnnotations?.getActiveController();
                    if (!controller) return false;
                    if (!checking) controller.toggleTool(tool);
                    return true;
                },
            });
        }
    }

    private registerFileMenu(): void {
        this.registerEvent(
            this.app.workspace.on("file-menu", (menu, file) => {
                if (!this.markdownEnabled()) return;
                if (!(file instanceof TFile)) return;
                if (file.extension.toLowerCase() !== "md") return;
                menu.addItem((item) =>
                    item
                        .setTitle("在阅读模式下批注")
                        .setIcon("zotero-highlight")
                        .onClick(() => {
                            void this.app.workspace
                                .getLeaf(false)
                                .setViewState({
                                    type: "markdown",
                                    state: {
                                        file: file.path,
                                        mode: "preview",
                                    },
                                    active: true,
                                });
                            this.toggleAnnotationSidebar(true);
                        }),
                );
            }),
        );
    }

    /* ================================================================ */
    /*  Vault events                                                     */
    /* ================================================================ */

    private registerVaultEvents(): void {
        // Track file renames to keep viewStates and .zf.json sidecar in sync
        this.registerEvent(
            this.app.vault.on("rename", (file, oldPath) => {
                services.viewStateService.renameViewState(oldPath, file.path);
                this.handleSidecarRename(file, oldPath);
            }),
        );

        // Clean up view state and .zf.json sidecar when an attachment is deleted
        this.registerEvent(
            this.app.vault.on("delete", (file) => {
                services.viewStateService.deleteViewState(file.path);
                this.handleSidecarDelete(file);
            }),
        );
    }

    /**
     * Open or close the annotations sidebar of the active reading view — or
     * only open it, with `forceReveal`.
     */
    private toggleAnnotationSidebar(forceReveal = false): void {
        this.nativeAnnotations?.toggleSidebar(forceReveal);
    }

    addIcons() {
        addIcon(
            "zotero-underline",
            `
            <path style="scale: 5;" fill-rule="evenodd" clip-rule="evenodd" d="M16 16L11 4H9L4 16H6.16667L7.41667 13H12.5833L13.8333 16H16ZM10 6.8L8.04167 11.5H11.9583L10 6.8ZM2 17H3H17H18V17.25V18V18.25H17H3H2V18V17.25V17Z" fill="currentColor"/>
            `,
        );

        addIcon(
            "zotero-highlight",
            `<path style="scale: 5;" fill-rule="evenodd" clip-rule="evenodd" d="M3 3H17V17H3V3ZM1.75 1.75H3H17H18.25V3V17V18.25H17H3H1.75V17V3V1.75ZM16 16L11 4H9L4 16H6.16667L7.41667 13H12.5833L13.8333 16H16ZM10 6.8L8.04167 11.5H11.9583L10 6.8Z" fill="currentColor"/>`,
        );

        addIcon(
            "zotero-note",
            `<path style="scale: 5;" d="M9.375 17.625H17.625V2.375H2.375V10.625M9.375 17.625L2.375 10.625M9.375 17.625V10.625H2.375" stroke="currentColor" stroke-width="1.25" fill="transparent"/>`,
        );
        addIcon(
            "zotero-image",
            `<path style="scale: 5;" d="M12 1.75H8V3H12V1.75Z" fill="currentColor"/><path style="scale: 5;" fill-rule="evenodd" clip-rule="evenodd" d="M4 4V16H16V4H4ZM14.75 5.25H5.25V14.75H14.75V5.25Z" fill="currentColor"/><path style="scale: 5;" d="M17 14H18.25V18.25H14V17H17V14Z" fill="currentColor"/><path style="scale: 5;" d="M18.25 8H17V12H18.25V8Z" fill="currentColor"/><path style="scale: 5;" d="M1.75 8H3V12H1.75V8Z" fill="currentColor"/><path style="scale: 5;" d="M8 17H12V18.25H8V17Z" fill="currentColor"/><path style="scale: 5;" d="M14 3H17V6H18.25V1.75H14V3Z" fill="currentColor"/><path style="scale: 5;" d="M3 3V6H1.75L1.75 1.75H6V3H3Z" fill="currentColor"/><path style="scale: 5;" d="M6 17H3L3 14L1.75 14V18.25H6V17Z" fill="currentColor"/>`,
        );
        addIcon(
            "zotero-icon",
            `
            <path
            style="fill:none;fill-opacity:1;stroke:currentColor;stroke-width:8.33331;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:none;stroke-opacity:1"
            d="m 17.213858,8.3334232 h 65.067213 l 5.218851,9.8385298 -44.69689,56.088003 H 87.163227 V 91.666577 H 17.550592 L 12.500086,81.155337 56.607743,25.992326 H 17.045509 Z"/>
            `,
        );
    }

    /**
     * Load settings into `this.settings` and return the non-settings
     * data.json parts for the caller to hand to ViewStateService.
     */
    private async loadSettings(): Promise<
        Pick<ZoteroReaderPluginData, "viewStates" | "customThemes">
    > {
        const raw = (await this.loadData()) as Record<string, unknown> | null;

        if (raw && "settings" in raw) {
            const data = raw as Partial<ZoteroReaderPluginData>;
            this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
            return {
                viewStates: { ...(data.viewStates ?? {}) },
                customThemes: data.customThemes ?? [],
            };
        }
        this.settings = { ...DEFAULT_SETTINGS };
        return { viewStates: {}, customThemes: [] };
    }

    async saveSettings() {
        const data: ZoteroReaderPluginData = {
            settings: this.settings,
            customThemes: services.viewStateService.getCustomThemes(),
            viewStates: services.viewStateService.getViewStatesMap(),
        };
        await this.saveData(data);
        services.updateSettings(this.settings);
        // Module switches take effect at once; other settings reach their
        // readers on their own schedule.
        this.applyModules();
    }

    /**
     * When a supported attachment is renamed, rename its co-located
     * `.zf.json` sidecar file to keep them in sync.
     */
    private handleSidecarRename(file: TAbstractFile, oldPath: string) {
        if (!(file instanceof TFile)) return;
        if (!SIDECAR_EXTENSIONS.includes(file.extension.toLowerCase()))
            return;

        const oldJsonPath = getLocalSidecarPath(
            oldPath,
            this.settings.localSidecarFolder,
        );
        const newJsonPath = getLocalSidecarPath(
            file.path,
            this.settings.localSidecarFolder,
        );
        if (oldJsonPath === newJsonPath) return;

        // renameFile handles both Vault-tracked and hidden (.dot folder) paths.
        renameFile(this.app, oldJsonPath, newJsonPath).catch((err) => {
            services.logService.error(
                `Failed to rename sidecar ${oldJsonPath} → ${newJsonPath}`,
                "Main",
                err,
            );
        });
    }

    /**
     * When a supported attachment is deleted, delete its
     * co-located `.zf.json` sidecar file.
     */
    private handleSidecarDelete(file: TAbstractFile) {
        if (!(file instanceof TFile)) return;
        if (!SIDECAR_EXTENSIONS.includes(file.extension.toLowerCase()))
            return;

        const jsonPath = getLocalSidecarPath(
            file.path,
            this.settings.localSidecarFolder,
        );
        // deleteFile handles both Vault-tracked and hidden (.dot folder) paths.
        deleteFile(this.app, jsonPath).catch((err) => {
            services.logService.error(
                `Failed to delete sidecar ${jsonPath}`,
                "Main",
                err,
            );
        });
    }
}
