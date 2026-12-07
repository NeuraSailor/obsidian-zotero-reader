/**
 * Manager: keeps exactly one {@linkcode ReadingAnnotations} alive per
 * Markdown view, routes every rendered reading-mode section to the view it
 * belongs to, and owns the per-file annotation stores.
 *
 * Obsidian's markdown post-processor runs for each section right after it
 * is rendered, with the section's source lines and the sizer of the view
 * that renders it (`ctx.containerEl`). That is the only hook needed: a
 * section can only render inside a view that exists, so the view is found
 * (and its controller created) on demand — no polling, no DOM watching for
 * views appearing or switching modes.
 */

import { MarkdownView, TFile } from "obsidian";

import { LocalDataManager } from "data/local-data-manager";
import { AnnotationStore } from "./annotation-store";
import type { SectionRecord, SidecarIO } from "./annotation-store";
import { ReadingAnnotations } from "./annotation-controller";
import { services } from "services/services";
import { markdownFeaturesOf } from "settings/types";
import { zrWarn } from "./annotation-shared";

import type ZoteroReader from "main";
import type { AnnotationJSON } from "types/zotero-reader";
import type { App, MarkdownPostProcessorContext } from "obsidian";
import type { MarkdownFeatures } from "settings/types";

export class NativeAnnotationManager {
    private readonly controllers = new Map<MarkdownView, ReadingAnnotations>();
    private readonly bySizer = new WeakMap<HTMLElement, ReadingAnnotations>();
    private readonly stores = new Map<string, AnnotationStore>();
    /** A destroyed manager keeps its registrations (Obsidian has no way to
     * drop them) but does nothing: every handler checks this. */
    private destroyed = false;
    private scanTimer: number | undefined;
    private lastActive?: ReadingAnnotations;

    constructor(private readonly plugin: ZoteroReader) {}

    start(): void {
        this.plugin.registerMarkdownPostProcessor((el, ctx) => {
            if (this.destroyed) return;
            const info = ctx.getSectionInfo(el);
            // Embeds and hover popovers render without section info.
            if (!info || !ctx.sourcePath) return;
            const sizer = (
                ctx as MarkdownPostProcessorContext & { containerEl?: HTMLElement }
            ).containerEl;
            if (!sizer) return;
            this.controllerForSizer(sizer)?.recordSection(
                el,
                ctx.sourcePath,
                info.lineStart,
                info.lineEnd,
            );
        });
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("layout-change", () => this.scheduleScan()),
        );
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("active-leaf-change", () => this.scheduleScan()),
        );
        // Theme / snippet changes re-blend the overlay (light ↔ dark).
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("css-change", () => this.scheduleSync()),
        );
        // Headings added or renamed: the outline pane is rebuilt.
        this.plugin.registerEvent(
            this.plugin.app.metadataCache.on("changed", (file) => {
                for (const controller of this.controllers.values()) {
                    if (controller.filePath === file.path) controller.refreshSidebar();
                }
            }),
        );
        this.plugin.registerEvent(
            this.plugin.app.vault.on("rename", (_file, oldPath) => {
                // The sidecar itself is renamed by main.ts; the store is
                // simply reopened for the new path.
                const store = this.stores.get(oldPath);
                if (store) {
                    this.stores.delete(oldPath);
                    void store.flush();
                }
            }),
        );
        this.plugin.registerEvent(
            this.plugin.app.vault.on("delete", (file) => {
                const store = this.stores.get(file.path);
                if (store) {
                    this.stores.delete(file.path);
                    store.dispose();
                }
            }),
        );
        this.scan();
    }

    destroy(): void {
        this.destroyed = true;
        if (this.scanTimer !== undefined) window.clearTimeout(this.scanTimer);
        for (const controller of this.controllers.values()) controller.destroy();
        this.controllers.clear();
        for (const store of this.stores.values()) store.dispose();
        this.stores.clear();
    }

    /**
     * Rebuild every view's controller — the component switches changed, and a
     * controller is built from them once.
     */
    restartViews(): void {
        if (this.destroyed) return;
        for (const controller of this.controllers.values()) {
            this.bySizer.delete(controller.sizerElement);
            controller.destroy();
        }
        this.controllers.clear();
        this.scan();
    }

    /* ================================================================ */
    /*  Views → controllers                                              */
    /* ================================================================ */

    private scheduleScan(): void {
        if (this.destroyed) return;
        if (this.scanTimer !== undefined) window.clearTimeout(this.scanTimer);
        this.scanTimer = window.setTimeout(() => {
            this.scanTimer = undefined;
            this.scan();
        }, 150);
    }

    /** Create controllers for new Markdown views, drop closed ones. */
    private scan(): void {
        if (this.destroyed) return;
        const views = new Set<MarkdownView>();
        for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
            const view = leaf.view;
            if (!(view instanceof MarkdownView)) continue;
            views.add(view);
            // A pane moved to a popout window gets fresh DOM.
            const existing = this.controllers.get(view);
            if (existing && !existing.valid) {
                existing.destroy();
                this.controllers.delete(view);
            }
            this.ensure(view);
        }
        for (const [view, controller] of [...this.controllers]) {
            if (views.has(view)) {
                controller.syncToolbar();
                continue;
            }
            controller.destroy();
            this.controllers.delete(view);
        }
        // A leaf that changed its file gets no section event for what the
        // renderer kept: the controller notices the file on its next sync.
        for (const controller of this.controllers.values()) controller.scheduleSync();
    }

    private ensure(view: MarkdownView): ReadingAnnotations | undefined {
        if (this.destroyed) return undefined;
        const existing = this.controllers.get(view);
        if (existing) return existing;
        let controller: ReadingAnnotations;
        try {
            controller = new ReadingAnnotations(view, this);
            controller.start();
        } catch (error) {
            zrWarn("cannot annotate reading view", error);
            return undefined;
        }
        this.controllers.set(view, controller);
        this.bySizer.set(controller.sizerElement, controller);
        return controller;
    }

    /** The controller whose view renders sections into `sizer`. */
    private controllerForSizer(sizer: HTMLElement): ReadingAnnotations | undefined {
        const existing = this.bySizer.get(sizer);
        if (existing) return existing;
        for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
            const view = leaf.view;
            if (view instanceof MarkdownView && view.contentEl.contains(sizer)) {
                return this.ensure(view);
            }
        }
        return undefined;
    }

    /** The controller of the active reading view (sticky across panes). */
    getActiveController(): ReadingAnnotations | undefined {
        const view = this.plugin.app.workspace.activeLeaf?.view;
        const active =
            view instanceof MarkdownView ? this.controllers.get(view) : undefined;
        if (active) this.lastActive = active;
        return active ?? this.lastActive;
    }

    /** Ribbon icon / command: open or close the sidebar of the active view. */
    toggleSidebar(forceReveal = false): void {
        const controller = this.getActiveController() ?? this.controllers.values().next().value;
        controller?.toggleSidebar(forceReveal);
    }

    private scheduleSync(): void {
        for (const controller of this.controllers.values()) controller.scheduleSync();
    }

    /* ================================================================ */
    /*  ControllerHost                                                   */
    /* ================================================================ */

    get app(): App {
        return this.plugin.app;
    }

    releaseRecord(rec: SectionRecord): void {
        this.stores.get(rec.path)?.drop(rec);
    }

    async openStore(path: string): Promise<AnnotationStore> {
        const existing = this.stores.get(path);
        if (existing) return existing;
        const store = await AnnotationStore.open(path, this.sidecarIO(path), window);
        const raced = this.stores.get(path);
        if (raced) return raced;
        this.stores.set(path, store);
        return store;
    }

    /** `.zf.json` sidecar next to the note (ZotFlow-compatible layout). */
    private sidecarIO(path: string): SidecarIO {
        const file = this.plugin.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) {
            return { load: async () => [], save: async () => undefined };
        }
        const manager = new LocalDataManager(file);
        return {
            load: () => manager.loadAnnotations(),
            save: (annotations) => manager.replaceAnnotations(annotations),
        };
    }

    tagSuggestions(): string[] {
        const names = new Set<string>();
        for (const store of this.stores.values()) {
            for (const ann of store.list()) {
                for (const tag of ann.tags ?? []) {
                    if (tag.name) names.add(tag.name);
                }
            }
        }
        for (const tag of Object.keys(this.plugin.app.metadataCache.getTags())) {
            const name = tag.replace(/^#/, "").trim();
            if (name) names.add(name);
        }
        return [...names].sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "accent" }),
        );
    }

    autoDisableTools(): boolean {
        return services.settings.autoDisableNoteImageTextTools;
    }

    /** The Markdown component switches (controllers are built from these). */
    markdownFeatures(): MarkdownFeatures {
        return markdownFeaturesOf(services.settings);
    }

    /** One reader state (engine): every view's sidebar follows. */
    sidebarChanged(): void {
        for (const controller of this.controllers.values()) controller.applySidebar();
    }

    reveal(controller: ReadingAnnotations): void {
        const leaf = controller.view.leaf;
        if (leaf) {
            this.plugin.app.workspace.setActiveLeaf(leaf, { focus: true });
        }
    }

    stateChanged(controller: ReadingAnnotations): void {
        controller.refreshSidebar();
    }

    /* ================================================================ */
    /*  Area snapshots                                                   */
    /* ================================================================ */

    /**
     * Load the stored snapshot of an area annotation (PNG by annotation
     * id) into memory, once per session.
     */
    async ensureAreaImage(annotation: AnnotationJSON): Promise<void> {
        if (annotation.type !== "image" || annotation.image) return;
        const folder = services.settings.annotationImageFolder.replace(/\/$/, "");
        const path = `${folder}/${annotation.id}.png`;
        const file = this.plugin.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return;
        try {
            const buffer = await this.plugin.app.vault.readBinary(file);
            const bytes = new Uint8Array(buffer);
            let binary = "";
            for (let i = 0; i < bytes.length; i += 0x8000) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            }
            annotation.image = `data:image/png;base64,${btoa(binary)}`;
        } catch (error) {
            zrWarn("cannot load area snapshot", path, error);
        }
    }
}
