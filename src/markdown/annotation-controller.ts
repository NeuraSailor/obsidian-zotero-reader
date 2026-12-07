/**
 * One reading-mode Markdown view with Zotero-style annotations.
 *
 * The controller owns everything visible in the view: the reader toolbar,
 * the overlay layer (highlight / underline rects, note icons, area boxes,
 * comment indicators, hover tint and the dashed selection outline), the
 * floating selection and annotation popups, the annotation tools and the
 * scroll-to-annotation navigation.
 *
 * Drawing follows the Zotero reader's annotation layer (reader/src/pdf
 * src/pdf/annotation-layer.js, AGPL-3.0): highlight = annotation color at
 * 0.4 blended with `multiply` (0.3 `plus-lighter` in dark mode), underline
 * = a strip along the glyph box's bottom edge, selected = a dashed blue
 * outline, commented = a small note glyph at the first line's corner.
 *
 * Sections come and go as Obsidian's reading mode lazily mounts them. The
 * controller never resolves anchors itself — it paints whatever the
 * {@linkcode AnnotationStore} has resolved in the section records
 * currently attached to its sizer, and re-paints on scroll / resize /
 * mutation. Coordinates are stored relative to the scroller's content
 * origin (Obsidian's own search-highlight convention), so plain scrolling
 * needs no re-measurement.
 */

import { Menu, Notice } from "obsidian";

import type { App, MarkdownView } from "obsidian";
import type {
    AnnotationJSON,
    BlockAnchorPosition,
    TextQuoteFragment,
} from "types/zotero-reader";
import type { MarkdownFeatures } from "settings/types";
import { TagEditModal } from "ui/modals/tag-edit";
import { saveAnnotationImage } from "ui/reader/annotation-images";
import {
    ANNOTATION_COLORS,
    DEFAULT_ANNOTATION_COLOR,
    blockFromPoint,
    blockSignature,
    canonicalOffsetOf,
    generateObjectKey,
    getRangeText,
    isBlockAnchorPosition,
    isTextQuotePosition,
    nearestHeadingLabel,
    offsetsToRange,
} from "./anchor";
import { FloatingUI } from "./annotation-floating";
import type { Box, FloatingHost } from "./annotation-floating";
import { AnnotationSidebar } from "./annotation-sidebar";
import {
    AREA_MIN_SIZE_PX,
    COMMENT_ICON_SIZE,
    NOTE_ICON_SIZE,
    SIDEBAR_MIN_WIDTH,
    appendNoteIcon,
    appendSwatchIcon,
    loadColorPref,
    loadModePref,
    loadSidebarOpenPref,
    loadSidebarWidthPref,
    mkButton,
    mkEl,
    runDragGesture,
    saveColorPref,
    saveModePref,
    saveSidebarOpenPref,
    saveSidebarWidthPref,
    zrWarn,
} from "./annotation-shared";
import type { AnnotationMode } from "./annotation-shared";
import { createSectionRecord } from "./annotation-store";
import type { AnnotationStore, KnownPart, SectionRecord } from "./annotation-store";
import { captureRegion } from "./area-capture";
import type { CaptureRegion } from "./area-capture";
import { ReaderToolbar } from "./reader-toolbar";
import type { Tool } from "./reader-toolbar";

/** Services the manager provides. */
export interface ControllerHost {
    readonly app: App;
    /** The annotation store of a Markdown file (loaded once, shared). */
    openStore(path: string): Promise<AnnotationStore>;
    /** A record this view replaced belongs to a store no longer bound here. */
    releaseRecord(rec: SectionRecord): void;
    /** Known tag names for autocomplete. */
    tagSuggestions(): string[];
    /** Setting: revert note / area / text tools to the pointer after one use. */
    autoDisableTools(): boolean;
    /** Which parts of the Markdown annotation layer this view builds. */
    markdownFeatures(): MarkdownFeatures;
    /** Load the stored snapshot of an area annotation into memory. */
    ensureAreaImage(annotation: AnnotationJSON): Promise<void>;
    /** The sidebar state (shared by every view) changed: apply it everywhere. */
    sidebarChanged(): void;
    /** Bring the controller's pane to the front. */
    reveal(controller: ReadingAnnotations): void;
    /** Selection / tool / annotation state of the view changed. */
    stateChanged(controller: ReadingAnnotations): void;
}

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Scroller origin and CSS-scale, for client ↔ content coordinates. */
interface Metrics {
    left: number;
    top: number;
    scale: number;
}

interface Geometry {
    type: string;
    /** Raw client rects of the resolved ranges, in content coordinates. */
    raw: Rect[];
    /** Line rects at the glyph box. */
    tight: Rect[];
    /** Line rects expanded to the line box (what a highlight paints). */
    rects: Rect[];
    lineHeight: number | undefined;
    bbox: Rect | null;
    /** Area box (content coordinates). */
    box: Rect | null;
    /** Note icon center (content coordinates). */
    point: { x: number; y: number } | null;
}

/** What a section contributes to the painting, measured once per layout. */
interface SectionMeasure {
    /** The sizer's width these numbers belong to. */
    width: number;
    /** Where the section sat: its offset and height in the scroller. */
    top: number;
    height: number;
    /** Raw range rects per annotation id, in content coordinates. */
    parts: Map<string, { raw: Rect[]; lineHeight: number | undefined }>;
    /** The box of each block-anchored annotation, in content coordinates. */
    blocks: Map<string, Rect>;
}

/** An empty geometry for `type`. */
function blankGeometry(type: string): Geometry {
    return {
        type,
        raw: [],
        tight: [],
        rects: [],
        lineHeight: undefined,
        bbox: null,
        box: null,
        point: null,
    };
}

interface GroupEntry {
    el: HTMLElement;
    sig: string;
}

/** A selection may not span more sections than this. */
const MAX_FRAGMENTS = 200;

/** Spacing of repeated line jumps while a navigation waits for its section. */
const NAV_RETRY_MS = 500;
/** How long a navigation waits for its section to render. */
const NAV_TIMEOUT_MS = 4000;

/** Below this much room for the text, the sidebar overlays it (engine: 768px). */
const SIDEBAR_MIN_CONTENT = 320;

const isTextType = (type: string): boolean =>
    type === "highlight" || type === "underline";

const clamp = (value: number, low: number, high: number): number =>
    Math.min(high, Math.max(low, value));

function unionRects(rects: readonly Rect[]): Rect | null {
    if (rects.length === 0) return null;
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const r of rects) {
        x1 = Math.min(x1, r.x);
        y1 = Math.min(y1, r.y);
        x2 = Math.max(x2, r.x + r.w);
        y2 = Math.max(y2, r.y + r.h);
    }
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function unionClientRects(rects: readonly DOMRect[]): Box | null {
    const union = unionRects(
        rects.map((r) => ({
            x: r.left,
            y: r.top,
            w: r.width,
            h: r.height,
        })),
    );
    if (!union) return null;
    return {
        left: union.x,
        top: union.y,
        width: union.w,
        height: union.h,
        right: union.x + union.w,
        bottom: union.y + union.h,
    };
}

/**
 * Collapse a range's client rects into one rect per text line: rects on the
 * same line that touch or overlap (inline emphasis, soft breaks) merge;
 * rects separated by a gap (table columns) stay apart.
 */
function mergeLines(raw: readonly Rect[]): Rect[] {
    const sorted = [...raw].sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: Rect[][] = [];
    for (const r of sorted) {
        const line = lines.find((l) => {
            const first = l[0]!;
            const overlap =
                Math.min(r.y + r.h, first.y + first.h) - Math.max(r.y, first.y);
            return overlap >= 0.5 * Math.min(r.h, first.h);
        });
        if (!line) {
            lines.push([{ ...r }]);
            continue;
        }
        const neighbor = line.find(
            (l) => r.x <= l.x + l.w + 2 && r.x + r.w >= l.x - 2,
        );
        if (neighbor) {
            const x = Math.min(neighbor.x, r.x);
            const y = Math.min(neighbor.y, r.y);
            neighbor.w = Math.max(neighbor.x + neighbor.w, r.x + r.w) - x;
            neighbor.h = Math.max(neighbor.y + neighbor.h, r.y + r.h) - y;
            neighbor.x = x;
            neighbor.y = y;
        } else {
            line.push({ ...r });
        }
    }
    return lines.flat();
}

const rectsOverlap = (a: Rect, b: Rect): boolean =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Engine selection outline: a rectangle with its corners cut off. */
function outlinePoints(r: Rect, chamfer: number): string {
    const c = Math.min(chamfer, r.w / 2, r.h / 2);
    const x2 = r.x + r.w;
    const y2 = r.y + r.h;
    return [
        [r.x + c, r.y],
        [x2 - c, r.y],
        [x2, r.y + c],
        [x2, y2 - c],
        [x2 - c, y2],
        [r.x + c, y2],
        [r.x, y2 - c],
        [r.x, r.y + c],
    ]
        .map((p) => `${p[0]},${p[1]}`)
        .join(" ");
}

/** The renderer's live section objects (Obsidian internal, best-effort). */
interface LiveSection {
    el: HTMLElement;
    start?: { line?: number };
    end?: { line?: number };
}

interface LiveRenderer {
    sections?: unknown;
    header?: { el?: Element };
    footer?: { el?: Element };
}

/** The constructors of a view's own window (a popout has its own realm). */
type WindowCtors = Window & {
    ResizeObserver: typeof ResizeObserver;
    MutationObserver: typeof MutationObserver;
    HTMLElement: typeof HTMLElement;
};

/** A request to bring an annotation into view (sidebar click). */
interface PendingNav {
    id: string;
    until: number;
    open: boolean;
    /** When to repeat the jump by source line (sections may still render). */
    nextJump: number;
}

export class ReadingAnnotations implements FloatingHost {
    readonly view: MarkdownView;
    readonly doc: Document;
    readonly win: Window;
    readonly app: App;

    private readonly hostEl: HTMLElement;
    private readonly previewEl: HTMLElement;
    private readonly sizerEl: HTMLElement;
    private readonly layer: HTMLElement;
    private readonly toolbar: ReaderToolbar | null;
    private readonly sidebar: AnnotationSidebar | null;
    private readonly sidebarResizer: HTMLElement;
    private readonly sidebarBackdrop: HTMLElement;
    private readonly floating: FloatingUI;
    /** What the module switches build into this view. */
    private readonly features: MarkdownFeatures;

    /** Whether the annotations sidebar is shown in this view. */
    private sidebarOpen = false;
    /** A note that has annotations opens with the sidebar (until toggled). */
    private sidebarAuto = false;
    private sidebarWidth = loadSidebarWidthPref();

    /** Section records of this view, by section element. */
    private readonly records = new Map<HTMLElement, SectionRecord>();
    private readonly groups = new Map<string, GroupEntry>();
    private readonly geoms = new Map<string, Geometry>();

    store: AnnotationStore | null = null;
    private storePath: string | null = null;
    private storeLoading = false;
    private bindFailures = 0;
    private unsubscribeStore: (() => void) | null = null;
    private storeGeneration = 0;

    private selected = new Set<string>();
    private hoverId: string | null = null;
    /** The note / area being dragged: its marks stay put while it moves. */
    private draggingId: string | null = null;

    private tool: Tool = "pointer";
    private toolColor = loadColorPref();
    private annotMode: AnnotationMode = loadModePref();
    private shown = true;

    private pointerDown = false;
    private suppressClickUntil = 0;
    private syncScheduled = false;
    /** Sections of the current render are still waiting to be registered. */
    private renderPending = false;
    private pointerFrame = 0;
    private lastPointer: { x: number; y: number } | null = null;
    private pendingNav: PendingNav | null = null;
    private pendingPopup: { id: string; focus: boolean } | null = null;
    private pendingRefresh = new Set<HTMLElement>();
    private refreshTimer: number | undefined;
    private selectionTimer: number | undefined;
    private destroyed = false;

    private readonly disposers: Array<() => void> = [];
    private readonly resizeObserver: ResizeObserver;
    private readonly mutationObserver: MutationObserver;

    constructor(
        view: MarkdownView,
        private readonly host: ControllerHost,
    ) {
        this.view = view;
        this.doc = view.contentEl.ownerDocument;
        this.win = this.doc.defaultView ?? window;
        this.app = host.app;
        const contentEl = view.contentEl;
        const reading = contentEl.querySelector<HTMLElement>(".markdown-reading-view");
        const preview =
            reading?.querySelector<HTMLElement>(".markdown-preview-view") ??
            contentEl.querySelector<HTMLElement>(".markdown-preview-view");
        if (!reading || !preview) {
            throw new Error("reading view container not found");
        }
        this.hostEl = reading;
        this.previewEl = preview;
        this.sizerEl =
            preview.querySelector<HTMLElement>(".markdown-preview-sizer") ?? preview;
        this.layer = mkEl(this.doc, "div", "zr-layer");
        this.floating = new FloatingUI(this);
        // The module switches decide what the view gets at all (settings
        // changes rebuild the controllers, so this is read once).
        this.features = host.markdownFeatures();
        this.toolbar = this.features.toolbar
            ? new ReaderToolbar(
                  this.doc,
                  {
                      getTool: () => this.tool,
                      setTool: (tool) => this.setTool(tool),
                      getColor: () => this.toolColor,
                      pickColor: () => this.pickToolColor(),
                      getShown: () => this.shown,
                      toggleShown: () => this.toggleShown(),
                      isSidebarOpen: () => this.sidebarOpen,
                      toggleSidebar: () => this.toggleSidebar(),
                  },
                  {
                      noteArea: this.features.noteArea,
                      sidebar: this.features.sidebar,
                  },
              )
            : null;
        this.sidebar = this.features.sidebar
            ? new AnnotationSidebar(this, {
                  app: this.app,
                  tagSuggestions: () => host.tagSuggestions(),
                  ensureAreaImage: (annotation) => host.ensureAreaImage(annotation),
                  outline: this.features.outline,
              })
            : null;
        this.sidebarResizer = mkEl(this.doc, "div", "zr-sidebar-resizer");
        this.sidebarResizer.addEventListener("pointerdown", (ev: PointerEvent) =>
            this.resizeSidebar(ev),
        );
        this.sidebarBackdrop = mkEl(this.doc, "div", "zr-sidebar-backdrop");
        this.sidebarBackdrop.addEventListener("click", () => this.toggleSidebar());
        const ctors = this.win as WindowCtors;
        this.resizeObserver = new ctors.ResizeObserver(() => {
            this.updateNarrow();
            this.scheduleSync();
        });
        this.mutationObserver = new ctors.MutationObserver((mutations) =>
            this.onMutations(mutations),
        );
    }

    /** False once the view's DOM was rebuilt elsewhere (pane popped out). */
    get valid(): boolean {
        return !this.destroyed && this.view.contentEl.contains(this.hostEl);
    }

    /* ================================================================ */
    /*  Lifecycle                                                        */
    /* ================================================================ */

    get filePath(): string | null {
        return this.storePath;
    }

    /** The reading view's content sizer — identifies this view's sections. */
    get sizerElement(): HTMLElement {
        return this.sizerEl;
    }

    start(): void {
        this.hostEl.classList.add("zr-host");
        // Toolbar on its own row, the sidebar beside the text (CSS grid).
        if (this.toolbar) this.hostEl.prepend(this.toolbar.el);
        if (this.sidebar) {
            if (this.toolbar) this.toolbar.el.after(this.sidebar.el);
            else this.hostEl.prepend(this.sidebar.el);
            this.hostEl.append(this.sidebarBackdrop, this.sidebarResizer);
        }
        this.previewEl.append(this.layer);
        this.resizeObserver.observe(this.sizerEl);
        this.resizeObserver.observe(this.hostEl);
        this.mutationObserver.observe(this.sizerEl, { childList: true, subtree: true });
        // Reading ↔ source mode toggles the reading view's inline display.
        this.mutationObserver.observe(this.hostEl, {
            attributes: true,
            attributeFilter: ["style"],
        });
        this.wire();
        // Sections that rendered before this controller existed — the plugin
        // was loaded or reloaded onto an open note — never reach the
        // post-processor: they are taken over as they are, not rendered again.
        this.adoptRenderedSections();
        void this.bindStore(this.view.file?.path ?? null);
    }

    /** Register the sections a view already shows (it rendered before us). */
    private adoptRenderedSections(): void {
        const path = this.view.file?.path ?? null;
        const live = this.liveSections();
        if (!path || !live) return;
        const frame = new Set<Element | null | undefined>([
            this.renderer()?.header?.el,
            this.renderer()?.footer?.el,
        ]);
        for (const section of live) {
            const el = section.el;
            const start = section.start?.line;
            const end = section.end?.line;
            // Empty ones render later and reach the post-processor then.
            if (!el || !el.childElementCount || frame.has(el) || this.records.has(el)) {
                continue;
            }
            if (typeof start !== "number" || typeof end !== "number" || start < 0) {
                continue;
            }
            this.recordSection(el, path, start, end);
        }
    }

    destroy(): void {
        this.destroyed = true;
        this.resizeObserver.disconnect();
        this.mutationObserver.disconnect();
        for (const dispose of this.disposers) dispose();
        this.disposers.length = 0;
        for (const timer of [this.refreshTimer, this.selectionTimer]) {
            if (timer !== undefined) this.win.clearTimeout(timer);
        }
        if (this.pointerFrame) this.win.cancelAnimationFrame(this.pointerFrame);
        this.unsubscribeStore?.();
        for (const rec of this.records.values()) this.store?.drop(rec);
        this.floating.dispose();
        this.toolbar?.destroy();
        this.layer.remove();
        this.sidebar?.el.remove();
        this.sidebarBackdrop.remove();
        this.sidebarResizer.remove();
        this.hostEl.classList.remove("zr-host");
        this.previewEl.classList.remove("zr-tool-note", "zr-tool-area");
        this.records.clear();
        this.measures.clear();
        this.lastAttached = [];
        this.groups.clear();
        this.geoms.clear();
    }

    /**
     * Bind the store of `path` (the file the view shows now). Sections of
     * the new file that rendered before the store finished loading are kept
     * and adopted when it arrives.
     */
    private async bindStore(path: string | null): Promise<void> {
        if (path === this.storePath && (this.store || this.storeLoading)) return;
        const generation = ++this.storeGeneration;
        this.detachStore(this.storePath);
        this.storePath = path;
        if (!path) return;
        this.storeLoading = true;
        let store: AnnotationStore;
        try {
            store = await this.host.openStore(path);
        } catch (error) {
            zrWarn("cannot open annotations for", path, error);
            if (generation !== this.storeGeneration) return;
            this.storeLoading = false;
            // A transient failure (the file is being written) gets a few retries.
            if (this.bindFailures++ < 3) {
                this.win.setTimeout(() => {
                    if (!this.destroyed) void this.bindStore(path);
                }, 3000);
            }
            return;
        }
        if (this.destroyed || generation !== this.storeGeneration) return;
        this.storeLoading = false;
        this.bindFailures = 0;
        this.store = store;
        this.unsubscribeStore = store.onChange(() => this.onStoreChange());
        for (const rec of this.records.values()) {
            if (rec.path === path) store.adopt(rec);
        }
        if (!this.renderPending) store.confirmHints(this);
        // Engine: a document that has annotations starts with the sidebar.
        this.sidebarAuto = store.list().length > 0;
        this.applySidebar();
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /**
     * Let go of the store and of every record of `path` (all if null). An
     * element the renderer still shows belongs to the file coming next: its
     * record is released but kept, and registered again for that file.
     */
    private detachStore(path: string | null): void {
        this.unsubscribeStore?.();
        this.unsubscribeStore = null;
        const live = new Set(this.liveSections()?.map((section) => section.el));
        for (const el of [...this.records.keys()]) {
            const rec = this.records.get(el);
            if (!rec || (path !== null && rec.path !== path)) continue;
            this.store?.drop(rec);
            if (!live.has(el)) this.records.delete(el);
        }
        this.store = null;
        this.floating.closeAnnotation();
        this.floating.hideSelection();
        this.selected.clear();
        for (const id of [...this.groups.keys()]) this.removeGroup(id);
        this.geoms.clear();
    }

    private onStoreChange(): void {
        const store = this.store;
        if (!store) return;
        this.paintStale = true;
        for (const id of [...this.selected]) {
            if (!store.get(id)) this.selected.delete(id);
        }
        const open = this.floating.currentPopupId();
        if (open && !store.get(open)) this.floating.closeAnnotation();
        else this.floating.refreshAnnotation();
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /* ================================================================ */
    /*  Section registry (fed by the markdown post-processor)             */
    /* ================================================================ */

    /** Obsidian rendered (or re-rendered) one section of this view. */
    recordSection(el: HTMLElement, path: string, lineStart: number, lineEnd: number): void {
        if (this.destroyed) return;
        this.registerRecord(createSectionRecord(el, path, lineStart, lineEnd, this));
    }

    private registerRecord(rec: SectionRecord): void {
        const previous = this.records.get(rec.el);
        this.records.set(rec.el, rec);
        // The renderer reuses a section element for identical HTML — even
        // across files. The old file's store must not keep it.
        if (previous && previous.path !== rec.path) this.host.releaseRecord(previous);
        // A render is under way from this registration until the list shows
        // every section registered — a render that replaces one section has
        // no other moment at which that could be observed.
        this.renderPending = true;
        const completed = this.reconcileLiveSections();
        if (this.store?.path === rec.path) {
            this.store.adopt(rec);
        } else if (
            !previous &&
            (this.view.file?.path ?? null) !== this.storePath &&
            rec.path === (this.view.file?.path ?? null)
        ) {
            // The view moved on to another file before the store followed.
            void this.bindStore(rec.path);
        }
        // The last section of a render is adopted here: the confirmation
        // below must see it.
        if (completed) this.store?.confirmHints(this);
        this.scheduleSync();
    }

    /**
     * Obsidian's renderer owns the live sections. Reading its list tells
     * which recorded elements were replaced for good (drop their record)
     * and which live ones shifted to other source lines (their line hints
     * move with them). A section whose HTML did not change is reused
     * without re-running the post-processors, so this — run on every sync
     * — is what keeps line hints exact after edits above an annotation.
     *
     * An element the renderer kept across files (identical HTML) gets no
     * post-processor for the new file either. It is registered again once
     * the new file's own sections start arriving — before that the list
     * may still show the previous file.
     *
     * Returns true at the moment a render completes (every section is
     * registered): the store's line hints are due for confirmation then.
     * Without the list, records are simply kept.
     */
    private reconcileLiveSections(): boolean {
        const renderer = this.renderer();
        const live = this.liveSections();
        if (!renderer || !live) return false;
        const currentPath = this.view.file?.path ?? null;
        const frame = new Set<Element | null | undefined>([
            renderer.header?.el,
            renderer.footer?.el,
        ]);
        const liveEls = new Set<HTMLElement>();
        const carried: LiveSection[] = [];
        let registered = false;
        let unregistered = false;
        for (const section of live) {
            if (!section.el) continue;
            liveEls.add(section.el);
            // The header and footer never go through the post-processors.
            if (frame.has(section.el)) continue;
            const rec = this.records.get(section.el);
            if (!rec) {
                unregistered = true;
                continue;
            }
            if (rec.path !== currentPath) {
                carried.push(section);
                continue;
            }
            registered = true;
            const lineStart = section.start?.line;
            const lineEnd = section.end?.line;
            if (
                typeof lineStart !== "number" ||
                typeof lineEnd !== "number" ||
                lineStart < 0 ||
                (lineStart === rec.lineStart && lineEnd === rec.lineEnd)
            ) {
                continue;
            }
            if (this.store?.path === rec.path) this.store.shiftLines(rec, lineStart);
            rec.lineStart = lineStart;
            rec.lineEnd = lineEnd;
        }
        for (const [el, rec] of [...this.records]) {
            if (!liveEls.has(el)) {
                this.records.delete(el);
                this.measures.delete(rec);
                if (this.store?.path === rec.path) this.store.drop(rec);
                else this.host.releaseRecord(rec);
            }
        }
        const store = this.store;
        if (registered && store && store.path === currentPath) {
            for (const section of carried) {
                const lineStart = section.start?.line;
                const lineEnd = section.end?.line;
                if (typeof lineStart !== "number" || typeof lineEnd !== "number" || lineStart < 0) {
                    continue;
                }
                const rec = createSectionRecord(section.el, store.path, lineStart, lineEnd, this);
                this.host.releaseRecord(this.records.get(section.el)!);
                this.records.set(section.el, rec);
                store.adopt(rec);
            }
        }
        if (unregistered) {
            this.renderPending = true;
            return false;
        }
        if (!this.renderPending) return false;
        // A render that completes before the store is bound is confirmed
        // by `bindStore`.
        this.renderPending = false;
        return store?.path === currentPath;
    }

    /** Obsidian's reading-mode renderer, when its internals are reachable. */
    private renderer(): LiveRenderer | null {
        const renderer = (
            this.view.previewMode as unknown as {
                renderer?: LiveRenderer;
            }
        ).renderer;
        return renderer ?? null;
    }

    private liveSections(): LiveSection[] | null {
        const sections = this.renderer()?.sections;
        return Array.isArray(sections) ? sections : null;
    }

    private recordOf(el: HTMLElement): SectionRecord | undefined {
        let node: HTMLElement | null = el;
        while (node && node.parentElement !== this.sizerEl) node = node.parentElement;
        return node ? this.records.get(node) : undefined;
    }

    /* ================================================================ */
    /*  Events                                                           */
    /* ================================================================ */

    private listen(
        target: EventTarget,
        type: string,
        listener: (event: never) => void,
        options?: AddEventListenerOptions | boolean,
    ): void {
        const bound = listener as EventListener;
        target.addEventListener(type, bound, options);
        this.disposers.push(() => target.removeEventListener(type, bound, options));
    }

    private wire(): void {
        this.listen(this.previewEl, "scroll", () => this.scheduleSync(), { passive: true });
        this.listen(this.previewEl, "pointerdown", (e: PointerEvent) => this.onPointerDown(e), true);
        this.listen(this.doc, "pointerup", () => this.onPointerUp(), true);
        this.listen(this.doc, "pointercancel", () => {
            this.pointerDown = false;
        }, true);
        this.listen(this.previewEl, "pointermove", (e: PointerEvent) => this.onPointerMove(e), {
            passive: true,
        });
        this.listen(this.previewEl, "pointerleave", () => {
            this.lastPointer = null;
            this.setHover(null);
        });
        this.listen(this.previewEl, "click", (e: MouseEvent) => this.onClick(e));
        this.listen(this.previewEl, "contextmenu", (e: MouseEvent) => this.onContextMenu(e));
        this.listen(this.doc, "selectionchange", () => this.onSelectionChange());
        this.listen(this.doc, "mousedown", (e: MouseEvent) => this.onDocMouseDown(e), true);
        this.listen(this.doc, "keydown", (e: KeyboardEvent) => this.onKeyDown(e));
        this.listen(this.win, "resize", () => this.scheduleSync());
    }

    /** Sections Obsidian re-attached, or whose content changed after render. */
    private onMutations(mutations: MutationRecord[]): void {
        const touched = new Set<HTMLElement>();
        for (const mutation of mutations) {
            const target = mutation.target as Node;
            if (target === this.hostEl) {
                // Reading ↔ source mode toggles the reading view's inline
                // display.
                if (this.previewEl.offsetWidth === 0) this.suspend();
                else this.scheduleSync();
                continue;
            }
            if (target === this.sizerEl) continue; // virtual-window attach/detach
            let el: HTMLElement | null =
                target.nodeType === 1 ? (target as HTMLElement) : target.parentElement;
            while (el && el.parentElement !== this.sizerEl) el = el.parentElement;
            if (el instanceof (this.win as WindowCtors).HTMLElement) touched.add(el);
        }
        if (touched.size === 0) return;
        for (const el of touched) this.pendingRefresh.add(el);
        if (this.refreshTimer !== undefined) this.win.clearTimeout(this.refreshTimer);
        this.refreshTimer = this.win.setTimeout(() => {
            this.refreshTimer = undefined;
            const pending = [...this.pendingRefresh];
            this.pendingRefresh.clear();
            for (const el of pending) {
                const old = this.records.get(el);
                // An emptied section is mid-re-render; its post-processor
                // will register it again.
                if (!old || el.childElementCount === 0) continue;
                this.registerRecord(
                    createSectionRecord(el, old.path, old.lineStart, old.lineEnd, this),
                );
            }
        }, 80);
    }

    private suspend(): void {
        this.floating.closeAnnotation();
        this.floating.hideSelection();
        this.setHover(null);
    }

    /* ================================================================ */
    /*  Coordinates and sync                                             */
    /* ================================================================ */

    scheduleSync(): void {
        if (this.syncScheduled || this.destroyed) return;
        this.syncScheduled = true;
        this.win.requestAnimationFrame(() => this.sync());
    }

    /** Scroller origin and CSS scale (Obsidian's search-highlight math). */
    private metrics(): Metrics | null {
        const el = this.previewEl;
        const rect = el.getBoundingClientRect();
        const offsetWidth = el.offsetWidth;
        if (!el.isConnected || offsetWidth === 0) return null;
        const scale = offsetWidth / Math.round(rect.width);
        return {
            left: rect.left,
            top: rect.top,
            scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
        };
    }

    private toContent(r: DOMRect, m: Metrics): Rect {
        return {
            x: (r.left - m.left + this.previewEl.scrollLeft) * m.scale,
            y: (r.top - m.top + this.previewEl.scrollTop) * m.scale,
            w: r.width * m.scale,
            h: r.height * m.scale,
        };
    }

    private toContentPoint(clientX: number, clientY: number, m: Metrics): { x: number; y: number } {
        return {
            x: (clientX - m.left + this.previewEl.scrollLeft) * m.scale,
            y: (clientY - m.top + this.previewEl.scrollTop) * m.scale,
        };
    }

    private toClientRect(r: Rect, m: Metrics): Box {
        const x = m.left + r.x / m.scale - this.previewEl.scrollLeft;
        const y = m.top + r.y / m.scale - this.previewEl.scrollTop;
        const w = r.w / m.scale;
        const h = r.h / m.scale;
        return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
    }

    private lineHeightOf(range: Range): number | undefined {
        const node = range.startContainer;
        const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
        if (!el || !this.previewEl.contains(el)) return undefined;
        const value = parseFloat(this.win.getComputedStyle(el).lineHeight);
        return Number.isFinite(value) && value > 0 ? value : undefined;
    }

    /**
     * Repaint what is on the page. The ranges of a section are measured once
     * per layout (width, position, height) and reused while those hold: a
     * plain scroll that attaches nothing new only pauses the popups and the
     * outline, it measures no text at all.
     */
    private sync = (): void => {
        this.syncScheduled = false;
        if (this.destroyed) return;
        if ((this.view.file?.path ?? null) !== this.storePath) {
            void this.bindStore(this.view.file?.path ?? null);
            return;
        }
        const store = this.store;
        const m = this.metrics();
        if (!store || !m) return;
        // The renderer's section list is what keeps line hints exact: a
        // section it reuses (HTML unchanged) never reaches the post-processor,
        // so its lines are read here on every sync.
        if (this.reconcileLiveSections()) store.confirmHints(this);
        // Marks stay on the page: the sizer's box, in content coordinates.
        const limits = this.toContent(this.sizerEl.getBoundingClientRect(), m);

        const records: SectionRecord[] = [];
        const elements: HTMLElement[] = [];
        for (const child of Array.from(this.sizerEl.children)) {
            const rec =
                child.nodeType === 1
                    ? this.records.get(child as HTMLElement)
                    : undefined;
            if (!rec || rec.path !== store.path) continue;
            records.push(rec);
            elements.push(child as HTMLElement);
        }
        const unchanged =
            !this.measuresStale &&
            !this.paintStale &&
            records.length === this.lastAttached.length &&
            records.every((rec, index) => rec === this.lastAttached[index]);
        if (unchanged) {
            this.afterSync(m);
            return;
        }
        this.lastAttached = records;
        this.measuresStale = false;
        this.paintStale = false;

        const width = this.sizerEl.offsetWidth;
        const geoms = new Map<string, Geometry>();
        for (let index = 0; index < records.length; index++) {
            const rec = records[index]!;
            const el = elements[index]!;
            this.resizeObserver.observe(el);
            const measure = this.measureSection(rec, el, width, m);
            for (const id of rec.parts.keys()) {
                const ann = store.get(id);
                if (!ann) continue;
                const g = geoms.get(id) ?? blankGeometry(ann.type);
                const part = measure.parts.get(id);
                if (part) {
                    for (const r of part.raw) g.raw.push(r);
                    if (part.lineHeight !== undefined) {
                        g.lineHeight = Math.max(g.lineHeight ?? 0, part.lineHeight);
                    }
                }
                geoms.set(id, g);
            }
            for (const id of rec.blocks.keys()) {
                const ann = store.get(id);
                if (!ann || !isBlockAnchorPosition(ann.position)) continue;
                const g = geoms.get(id) ?? blankGeometry(ann.type);
                const box = measure.blocks.get(id);
                if (box) {
                    const pos = ann.position;
                    const x = box.x + pos.x * box.w;
                    const y = box.y + pos.y * box.h;
                    if (pos.w !== undefined && pos.h !== undefined) {
                        g.box = { x, y, w: pos.w * box.w, h: pos.h * box.h };
                    } else {
                        g.point = { x, y };
                    }
                }
                geoms.set(id, g);
            }
        }

        this.geoms.clear();
        for (const [id, g] of geoms) {
            const ann = store.get(id);
            if (!ann) continue;
            this.finalize(g, limits);
            this.geoms.set(id, g);
            this.paint(id, ann, g);
        }
        for (const id of [...this.groups.keys()]) {
            if (!this.geoms.has(id)) this.removeGroup(id);
        }
        this.layoutCommentIcons();
        this.afterSync(m);
    };

    /**
     * The ranges and blocks of a section in content coordinates, measured
     * once and kept while the section sits where it was measured. A new or
     * moved annotation is measured on its own.
     */
    private measureSection(
        rec: SectionRecord,
        el: HTMLElement,
        width: number,
        m: Metrics,
    ): SectionMeasure {
        const top = el.offsetTop;
        const height = el.offsetHeight;
        let measure = this.measures.get(rec);
        if (
            !measure ||
            measure.width !== width ||
            measure.top !== top ||
            measure.height !== height
        ) {
            measure = { width, top, height, parts: new Map(), blocks: new Map() };
            this.measures.set(rec, measure);
        }
        for (const [id, parts] of rec.parts) {
            if (measure.parts.has(id)) continue;
            const raw: Rect[] = [];
            let lineHeight: number | undefined;
            for (const part of parts) {
                // A Range does not survive its section being taken out of the
                // DOM: one is built from the offsets while it is on the page.
                const range = offsetsToRange(this.doc, rec.units, part.start, part.end);
                if (!range) continue;
                const own = this.lineHeightOf(range);
                if (own !== undefined) {
                    lineHeight = Math.max(lineHeight ?? 0, own);
                }
                for (const r of Array.from(range.getClientRects())) {
                    if (r.width < 0.5 || r.height < 0.5) continue;
                    raw.push(this.toContent(r, m));
                }
            }
            measure.parts.set(id, { raw, lineHeight });
        }
        for (const [id, block] of rec.blocks) {
            if (measure.blocks.has(id)) continue;
            const r = block.getBoundingClientRect();
            if (r.width || r.height) measure.blocks.set(id, this.toContent(r, m));
        }
        return measure;
    }

    /** Measurements of the sections on the page, by record. */
    private readonly measures = new Map<SectionRecord, SectionMeasure>();
    /** The attached records of the last full sync (checked by identity). */
    private lastAttached: SectionRecord[] = [];
    /** Set when a measurement could be out of date (a mark moved). */
    private measuresStale = true;
    /** Set when what an annotation paints may differ (selection, says the store). */
    private paintStale = true;

    /** Keep a box on the page, shrunk to the sizer's box if it is larger. */
    private clampBox(box: Rect, limits: Rect): Rect {
        const w = Math.min(box.w, limits.w);
        const h = Math.min(box.h, limits.h);
        return {
            x: clamp(box.x, limits.x, limits.x + limits.w - w),
            y: clamp(box.y, limits.y, limits.y + limits.h - h),
            w,
            h,
        };
    }

    private finalize(g: Geometry, limits: Rect): void {
        g.tight = mergeLines(g.raw);
        if (isTextType(g.type)) {
            const lineHeight = g.lineHeight ?? 0; // computed px, like `g.raw`
            g.rects = g.tight.map((r) => {
                const extra = lineHeight > r.h ? (lineHeight - r.h) / 2 : 0;
                return { x: r.x, y: r.y - extra, w: r.w, h: r.h + extra * 2 };
            });
            g.bbox = unionRects(g.rects);
        } else if (g.box) {
            g.box = this.clampBox(g.box, limits);
            g.bbox = g.box;
        } else if (g.type === "note") {
            // A note without a block anchor (legacy, text-anchored) sits
            // right of the end of its quoted text.
            if (!g.point && g.tight.length > 0) {
                const last = g.tight[g.tight.length - 1]!;
                g.point = { x: last.x + last.w + NOTE_ICON_SIZE / 2, y: last.y + last.h / 2 };
            }
            if (g.point) {
                const half = NOTE_ICON_SIZE / 2;
                g.point = {
                    x: clamp(g.point.x, limits.x + half, limits.x + limits.w - half),
                    y: clamp(g.point.y, limits.y + half, limits.y + limits.h - half),
                };
                g.bbox = { x: g.point.x - half, y: g.point.y - half, w: NOTE_ICON_SIZE, h: NOTE_ICON_SIZE };
            }
        }
    }

    /* ================================================================ */
    /*  Painting                                                         */
    /* ================================================================ */

    private place(el: HTMLElement, r: Rect): HTMLElement {
        el.style.left = `${Math.round(r.x * 10) / 10}px`;
        el.style.top = `${Math.round(r.y * 10) / 10}px`;
        el.style.width = `${Math.max(0, Math.round(r.w * 10) / 10)}px`;
        el.style.height = `${Math.max(0, Math.round(r.h * 10) / 10)}px`;
        return el;
    }

    private paint(id: string, ann: AnnotationJSON, g: Geometry): void {
        const selected = this.selected.has(id);
        const hover = this.hoverId === id;
        const sig = JSON.stringify([
            g.type,
            g.rects,
            g.tight,
            g.box,
            g.point,
            selected,
            hover,
            !!ann.comment,
            ann.color,
        ]);
        let entry = this.groups.get(id);
        // A dragged mark is the one under the pointer: repaint after the drop.
        if (entry && (entry.sig === sig || this.draggingId === id)) return;
        if (!entry) {
            const el = mkEl(this.doc, "div", "zr-group");
            el.dataset.id = id;
            this.layer.append(el);
            entry = { el, sig: "" };
            this.groups.set(id, entry);
        }
        entry.sig = sig;
        const el = entry.el;
        const doc = this.doc;
        const color = ann.color ?? DEFAULT_ANNOTATION_COLOR;
        el.dataset.type = g.type;
        el.classList.toggle("is-selected", selected);
        el.classList.toggle("is-hover", hover);
        el.style.setProperty("--zr-color", color);

        const children: HTMLElement[] = [];
        if (isTextType(g.type)) {
            // Hover tint: each line, 2px taller, inset 1px (engine `_pushHover`).
            for (const r of g.tight) {
                children.push(
                    this.place(
                        mkEl(doc, "div", "zr-rect zr-hover-rect"),
                        { x: r.x + 1, y: r.y - 2, w: r.w - 2, h: r.h + 4 },
                    ),
                );
            }
            const underline = g.type === "underline";
            for (const r of g.tight) {
                const rect = underline
                    ? { x: r.x, y: r.y + r.h - 2, w: r.w, h: 2 }
                    : r;
                children.push(
                    this.place(mkEl(doc, "div", `zr-rect ${underline ? "zr-ul" : "zr-hl"}`), rect),
                );
            }
        } else if (g.box) {
            const box = this.place(mkEl(doc, "div", "zr-area"), g.box);
            this.makeInteractive(box, id);
            children.push(box);
        } else if (g.point) {
            const note = mkEl(doc, "div", "zr-note");
            note.style.left = `${g.point.x - NOTE_ICON_SIZE / 2}px`;
            note.style.top = `${g.point.y - NOTE_ICON_SIZE / 2}px`;
            appendNoteIcon(doc, note, color);
            this.makeInteractive(note, id);
            children.push(note);
        }
        if (ann.comment && g.bbox && (isTextType(g.type) || g.type === "image")) {
            // Engine `_pushCommentIcons`: centered on the left edge of the
            // first text rect (the area's rect), its top a third of the icon
            // above that rect's bottom edge.
            const anchor = isTextType(g.type) ? (g.tight[0] ?? g.rects[0]) : g.box;
            if (anchor) {
                const icon = mkEl(doc, "div", "zr-cicon");
                icon.style.left = `${anchor.x - COMMENT_ICON_SIZE / 2}px`;
                icon.style.top = `${anchor.y + anchor.h - COMMENT_ICON_SIZE / 3}px`;
                icon.dataset.anchor = `${anchor.x},${anchor.y + anchor.h}`;
                appendNoteIcon(doc, icon, color);
                children.push(icon);
            }
        }
        if (selected && g.bbox) {
            children.push(this.buildOutline(g.bbox, g.type === "image" ? 3 : 2));
        }
        el.replaceChildren(...children);
    }

    /**
     * The dashed blue selection outline around an annotation's bounds. It
     * never sticks out of the page sideways (that would add a horizontal
     * scrollbar), so it hugs the annotation closer at the page's edges.
     */
    private buildOutline(bbox: Rect, strokeWidth: number): HTMLElement {
        const pad = 8;
        const left = Math.max(0, bbox.x - pad);
        const o = {
            x: left,
            y: bbox.y - pad,
            w: Math.max(0, Math.min(this.previewEl.clientWidth, bbox.x + bbox.w + pad) - left),
            h: bbox.h + pad * 2,
        };
        const ns = "http://www.w3.org/2000/svg";
        const svg = this.doc.createElementNS(ns, "svg");
        svg.setAttribute("class", "zr-outline");
        svg.setAttribute("viewBox", `0 0 ${o.w} ${o.h}`);
        svg.style.left = `${o.x}px`;
        svg.style.top = `${o.y}px`;
        svg.style.width = `${o.w}px`;
        svg.style.height = `${o.h}px`;
        const polygon = this.doc.createElementNS(ns, "polygon");
        polygon.setAttribute("points", outlinePoints({ x: 0, y: 0, w: o.w, h: o.h }, 10));
        polygon.setAttribute("fill", "none");
        polygon.setAttribute("stroke", "#6d95e0");
        polygon.setAttribute("stroke-width", String(strokeWidth));
        polygon.setAttribute("stroke-dasharray", "5 3");
        svg.append(polygon);
        return svg as unknown as HTMLElement;
    }

    /**
     * Comment indicators that would overlap an earlier one shift right by
     * two thirds of its width (engine `_pushCommentIcons`).
     */
    private layoutCommentIcons(): void {
        const placed: Rect[] = [];
        for (const [, entry] of this.groups) {
            const icon = entry.el.querySelector<HTMLElement>(".zr-cicon");
            if (!icon?.dataset.anchor) continue;
            const [ax, ay] = icon.dataset.anchor.split(",").map(Number);
            if (!Number.isFinite(ax) || !Number.isFinite(ay)) continue;
            let r: Rect = {
                x: ax! - COMMENT_ICON_SIZE / 2,
                y: ay! - COMMENT_ICON_SIZE / 3,
                w: COMMENT_ICON_SIZE,
                h: COMMENT_ICON_SIZE,
            };
            for (const other of placed) {
                if (rectsOverlap(r, other)) r = { ...r, x: other.x + (other.w * 2) / 3 };
            }
            placed.push(r);
            icon.style.left = `${r.x}px`;
        }
    }

    private removeGroup(id: string): void {
        const entry = this.groups.get(id);
        if (!entry) return;
        entry.el.remove();
        this.groups.delete(id);
    }

    /* ================================================================ */
    /*  After each sync: navigation, popups                              */
    /* ================================================================ */

    private afterSync(m: Metrics): void {
        if (this.pendingNav) {
            const nav = this.pendingNav;
            const g = this.geoms.get(nav.id);
            const now = performance.now();
            if (g?.bbox) {
                this.pendingNav = null;
                this.scrollIntoView(g, m);
                if (nav.open) this.openPopup(nav.id, true);
            } else if (now > nav.until) {
                this.pendingNav = null;
            } else if (now >= nav.nextJump) {
                // The jump by source line found nothing yet: sections may
                // still be rendering. Jump again until they are.
                nav.nextJump = now + NAV_RETRY_MS;
                const line = this.store?.displayLine(nav.id) ?? -1;
                if (line >= 0) this.view.previewMode.applyScroll(line);
            }
        }
        if (this.pendingPopup) {
            const { id, focus } = this.pendingPopup;
            if (this.geoms.get(id)?.bbox) {
                this.pendingPopup = null;
                this.openPopup(id, focus);
            }
        }
        const open = this.floating.currentPopupId();
        if (open) {
            const g = this.geoms.get(open);
            // The popup rides with its annotation; an annotation that left
            // the rendered window takes its popup with it.
            if (g?.bbox) this.floating.repositionAnnotation(this.toClientRect(g.bbox, m));
            else this.floating.closeAnnotation();
        }
        if (this.floating.isSelectionOpen()) {
            const selection = this.win.getSelection();
            if (
                selection &&
                !selection.isCollapsed &&
                selection.rangeCount > 0 &&
                this.previewEl.contains(selection.getRangeAt(0).commonAncestorContainer)
            ) {
                const rect = unionClientRects(
                    Array.from(selection.getRangeAt(0).getClientRects()),
                );
                if (rect) this.floating.repositionSelection(rect);
                else this.floating.hideSelection();
            } else {
                this.floating.hideSelection();
            }
        }
        // The outline follows the reading position (Dynamic Outline's trick).
        if (this.sidebarOpen) this.sidebar?.follow(this.currentLine());
    }

    private scrollIntoView(g: Geometry, m: Metrics): void {
        if (!g.bbox) return;
        const c = this.toClientRect(g.bbox, m);
        const viewportTop = m.top;
        const viewportHeight = this.previewEl.clientHeight;
        const target = c.top - (viewportTop + (viewportHeight - c.height) / 2);
        const visible =
            c.top >= viewportTop && c.bottom <= viewportTop + viewportHeight;
        this.previewEl.scrollTo({
            top: this.previewEl.scrollTop + target,
            behavior: visible ? "smooth" : "auto",
        });
    }

    private openPopup(id: string, focus: boolean): void {
        if (this.sidebarOpen) {
            // Engine: with the annotations sidebar open, the selection lives
            // in its card — the popup is shown only while the sidebar is closed.
            if (focus) this.sidebar?.focusComment(id);
            return;
        }
        if (!this.features.popup) return;
        const g = this.geoms.get(id);
        const m = this.metrics();
        if (!g?.bbox || !m) return;
        this.floating.openAnnotation(id, this.toClientRect(g.bbox, m), focus);
    }

    /* ================================================================ */
    /*  Sidebar (engine `#sidebarContainer`)                             */
    /* ================================================================ */

    private get sidebarWanted(): boolean {
        return this.features.sidebar && (loadSidebarOpenPref() ?? this.sidebarAuto);
    }

    /** Toolbar button, backdrop or command: the state is every view's. */
    toggleSidebar(forceReveal = false): void {
        if (!this.features.sidebar) return;
        saveSidebarOpenPref(forceReveal || !this.sidebarOpen);
        this.host.sidebarChanged();
    }

    /** Show or hide the sidebar of this view as the shared state says. */
    applySidebar(): void {
        const open = this.sidebarWanted;
        this.hostEl.style.setProperty("--zr-sidebar-width", `${this.sidebarWidth}px`);
        this.updateNarrow();
        if (open === this.sidebarOpen) return;
        this.sidebarOpen = open;
        this.hostEl.classList.toggle("zr-sidebar-open", open);
        if (open) {
            // The open popup hands its selection over to the sidebar's card.
            const popup = this.floating.currentPopupId();
            this.floating.closeAnnotation();
            if (popup) this.selected = new Set([popup]);
            this.sidebar?.render();
        }
        this.toolbar?.sync();
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /** The annotations, the selection or the tool changed: update the list. */
    refreshSidebar(): void {
        if (this.sidebarOpen) this.sidebar?.render();
    }

    /** The outline sidebar's click: jump to a source line. */
    goToLine(line: number): void {
        if (!Number.isFinite(line) || line < 0) return;
        this.view.previewMode.applyScroll(line);
        this.scheduleSync();
    }

    /** The source line at the top of the view (Obsidian's preview `getScroll`). */
    private currentLine(): number | null {
        const preview = this.view.previewMode as unknown as {
            getScroll?: () => number | null;
        };
        const line = preview.getScroll?.();
        return typeof line === "number" && Number.isFinite(line) ? line : null;
    }

    /** Narrow view: the sidebar overlays the text instead of squeezing it. */
    private updateNarrow(): void {
        if (!this.features.sidebar) return;
        this.hostEl.classList.toggle(
            "zr-narrow",
            this.hostEl.clientWidth < this.sidebarWidth + SIDEBAR_MIN_CONTENT,
        );
    }

    /** Engine `sidebar-resizer`: drag its edge, 180px to half the view. */
    private resizeSidebar(ev: PointerEvent): void {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        const left = this.hostEl.getBoundingClientRect().left;
        const limit = Math.max(SIDEBAR_MIN_WIDTH, Math.floor(this.hostEl.clientWidth / 2));
        const doc = this.doc;
        this.sidebarResizer.classList.add("is-resizing");
        const move = (e: PointerEvent): void => {
            this.sidebarWidth = clamp(Math.round(e.clientX - left), SIDEBAR_MIN_WIDTH, limit);
            this.applySidebar();
        };
        const finish = (): void => {
            doc.removeEventListener("pointermove", move, true);
            doc.removeEventListener("pointerup", finish, true);
            doc.removeEventListener("pointercancel", finish, true);
            this.sidebarResizer.classList.remove("is-resizing");
            saveSidebarWidthPref(this.sidebarWidth);
        };
        doc.addEventListener("pointermove", move, true);
        doc.addEventListener("pointerup", finish, true);
        doc.addEventListener("pointercancel", finish, true);
    }

    /* ================================================================ */
    /*  Pointer / keyboard                                               */
    /* ================================================================ */

    private onPointerDown(ev: PointerEvent): void {
        if (ev.button !== 0) return;
        const target = ev.target as Node | null;
        // Note icons and area boxes run their own gesture.
        if (target && this.layer.contains(target)) return;
        this.pointerDown = true;
        this.floating.hideSelection();
        // Pressing the page elsewhere drops the selection (engine); with a
        // popup open, the document's mousedown handler does that.
        if (this.selected.size > 0 && !this.floating.isAnyPopupOpen()) {
            this.selected.clear();
            this.scheduleSync();
            this.host.stateChanged(this);
        }
        if (this.tool === "note" || this.tool === "area") {
            ev.preventDefault();
            ev.stopPropagation();
            // The gesture ends with a click on the page: it must not select
            // whatever annotation happens to be under the pointer.
            this.suppressClickUntil = performance.now() + 400;
            if (this.tool === "note") this.placeNote(ev.clientX, ev.clientY);
            else this.drawArea(ev);
        }
    }

    private onPointerUp(): void {
        if (!this.pointerDown) return;
        this.pointerDown = false;
        this.win.setTimeout(() => this.checkSelection(), 0);
    }

    private onSelectionChange(): void {
        if (this.pointerDown) return; // wait for the drag to end
        if (this.selectionTimer !== undefined) this.win.clearTimeout(this.selectionTimer);
        this.selectionTimer = this.win.setTimeout(() => {
            this.selectionTimer = undefined;
            this.checkSelection();
        }, 120);
    }

    /** A finished text selection: annotate (tool armed) or offer the palette. */
    private checkSelection(): void {
        if (this.destroyed) return;
        const selection = this.win.getSelection();
        if (
            !selection ||
            selection.isCollapsed ||
            selection.rangeCount === 0 ||
            !this.previewEl.contains(selection.getRangeAt(0).commonAncestorContainer)
        ) {
            this.floating.hideSelection();
            return;
        }
        if (this.tool === "highlight" || this.tool === "underline") {
            // Engine text tools: selecting text is the whole gesture.
            this.createFromSelection(this.toolColor, this.tool);
            if (this.host.autoDisableTools()) this.setTool("pointer");
            return;
        }
        if (!this.features.palette) {
            this.floating.hideSelection();
            return;
        }
        const rect = unionClientRects(
            Array.from(selection.getRangeAt(0).getClientRects()),
        );
        if (rect) this.floating.showSelection(rect);
        else this.floating.hideSelection();
    }

    private onPointerMove(ev: PointerEvent): void {
        this.lastPointer = { x: ev.clientX, y: ev.clientY };
        if (this.pointerFrame) return;
        this.pointerFrame = this.win.requestAnimationFrame(() => {
            this.pointerFrame = 0;
            const p = this.lastPointer;
            if (!p || this.pointerDown || this.destroyed) return;
            this.setHover(this.hitTest(p.x, p.y));
        });
    }

    private setHover(id: string | null): void {
        if (this.hoverId === id) return;
        if (this.hoverId) this.groups.get(this.hoverId)?.el.classList.remove("is-hover");
        this.hoverId = id;
        if (id) this.groups.get(id)?.el.classList.add("is-hover");
    }

    /** Text annotations have no hit-testing DOM; test their painted rects. */
    private hitTest(clientX: number, clientY: number): string | null {
        const m = this.metrics();
        if (!m) return null;
        for (const [id, g] of this.geoms) {
            if (!isTextType(g.type)) continue;
            for (const r of g.rects) {
                const c = this.toClientRect(r, m);
                if (
                    clientX >= c.left - 2 &&
                    clientX <= c.right + 2 &&
                    clientY >= c.top - 1 &&
                    clientY <= c.bottom + 1
                ) {
                    return id;
                }
            }
        }
        return null;
    }

    private onClick(ev: MouseEvent): void {
        if (ev.button !== 0 || performance.now() < this.suppressClickUntil) return;
        const target = ev.target as Element | null;
        if (
            !target ||
            this.layer.contains(target) ||
            target.closest(
                "a, button, input, .collapse-indicator, .task-list-item-checkbox, .internal-embed, .metadata-container",
            )
        ) {
            return;
        }
        const selection = this.win.getSelection();
        if (selection && !selection.isCollapsed) return;
        const id = this.hitTest(ev.clientX, ev.clientY);
        if (id) {
            ev.preventDefault();
            // Clicking the annotation whose popup is already open keeps it.
            if (this.floating.currentPopupId() !== id) this.activate(id);
        }
    }

    private onContextMenu(ev: MouseEvent): void {
        const id = this.hitTest(ev.clientX, ev.clientY);
        if (!id || !this.store?.get(id)) return;
        ev.preventDefault();
        this.activate(id);
        this.openMenuAt({ x: ev.clientX, y: ev.clientY }, (menu) => {
            if (this.store?.get(id)) this.fillAnnotationMenu(menu, id);
        });
    }

    private onDocMouseDown(ev: MouseEvent): void {
        if (!this.floating.isAnyPopupOpen()) return;
        const target = ev.target as Node | null;
        if (target && (this.floating.contains(target) || this.layer.contains(target))) return;
        const current = this.floating.currentPopupId();
        if (current && this.hitTest(ev.clientX, ev.clientY) === current) return;
        this.deselect();
    }

    private onKeyDown(ev: KeyboardEvent): void {
        if (ev.key !== "Escape") return;
        let handled = false;
        if (this.tool !== "pointer") {
            this.setTool("pointer");
            handled = true;
        }
        if (this.floating.isAnyPopupOpen()) {
            this.floating.closeAnnotation();
            handled = true;
        }
        if (this.floating.isSelectionOpen()) {
            this.floating.hideSelection();
            handled = true;
        }
        if (handled) ev.stopPropagation();
    }

    private activate(id: string, focus = false): void {
        this.pendingNav = null;
        this.floating.closeAnnotation();
        this.floating.hideSelection();
        this.pendingPopup = { id, focus };
        this.selected = new Set([id]);
        this.paintStale = true;
        this.sync();
        this.host.stateChanged(this);
    }

    private deselect(): void {
        const wasOpen = this.floating.isAnyPopupOpen();
        this.floating.closeAnnotation();
        if (wasOpen) return; // closeAnnotation() re-syncs the selection
        if (this.selected.size === 0) return;
        this.selected.clear();
        this.paintStale = true;
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /** Note icons and area boxes: click = popup, drag = move. */
    private makeInteractive(el: HTMLElement, id: string): void {
        // Nothing may reach Obsidian's reading-view handlers: its double
        // click detector switches the pane to source mode.
        for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
            el.addEventListener(type, (event) => event.stopPropagation());
        }
        el.addEventListener("pointerdown", (ev: PointerEvent) => this.onMarkDown(ev, id, el));
        el.addEventListener("pointerenter", () => this.setHover(id));
        el.addEventListener("pointerleave", () => this.setHover(null));
    }

    private onMarkDown(ev: PointerEvent, id: string, el: HTMLElement): void {
        if (ev.button !== 0) return;
        // No text selection may start from the mark.
        ev.preventDefault();
        this.suppressClickUntil = performance.now() + 400;
        this.pointerDown = false;
        const ann = this.store?.get(id);
        const m = this.metrics();
        if (!ann || !m) return;
        const start = el.getBoundingClientRect();
        // The mark keeps its grip: it moves by the pointer's travel.
        const grab = { x: ev.clientX - start.left, y: ev.clientY - start.top };
        const size = { w: start.width / m.scale, h: start.height / m.scale };
        runDragGesture({
            initialEvent: ev,
            captureEl: el,
            onStart: () => {
                this.draggingId = id;
                el.classList.add("is-dragging");
                this.suspend();
                this.deselect();
            },
            onMove: (e) => {
                const metrics = this.metrics();
                if (!metrics) return;
                const p = this.toContentPoint(
                    e.clientX - grab.x,
                    e.clientY - grab.y,
                    metrics,
                );
                el.style.left = `${p.x}px`;
                el.style.top = `${p.y}px`;
            },
            onFinish: (e, moved) => {
                this.draggingId = null;
                // The mark is still see-through while the drop is resolved:
                // it sits under the pointer and must not answer for the block
                // beneath it.
                if (moved) {
                    this.reanchor(
                        id,
                        e.clientX - grab.x + start.width / 2,
                        e.clientY - grab.y + start.height / 2,
                        size,
                    );
                }
                el.classList.remove("is-dragging");
                if (!moved) this.activate(id);
            },
        });
    }

    /** Forget a mark's painted state, so the next sync rebuilds it. */
    private invalidate(id: string): void {
        const entry = this.groups.get(id);
        if (entry) entry.sig = "";
    }

    /**
     * A dragged note / area takes the block under it as anchor; `(centerX,
     * centerY)` is the mark's center after the move.
     */
    private reanchor(
        id: string,
        centerX: number,
        centerY: number,
        size: { w: number; h: number },
    ): void {
        const store = this.store;
        const ann = store?.get(id);
        const anchor = this.blockAnchorAt(centerX, centerY);
        if (!store || !ann || !anchor) {
            // Back where it was.
            this.invalidate(id);
            this.scheduleSync();
            return;
        }
        const { rec, block, rect } = anchor;
        const previous = ann.position;
        const width = rect.width || 1;
        const height = rect.height || 1;
        const area =
            isBlockAnchorPosition(previous) &&
            previous.w !== undefined &&
            previous.h !== undefined;
        const w = area ? clamp(size.w / width, 0.02, 3) : 0;
        const h = area ? clamp(size.h / height, 0.02, 3) : 0;
        const next: BlockAnchorPosition = {
            type: "BlockAnchor",
            line: rec.lineStart,
            block: blockSignature(block),
            // Fractions of the block's box; a note stores its center, an
            // area its top-left corner.
            x: clamp((centerX - rect.left) / width - w / 2, -1, 2),
            y: clamp((centerY - rect.top) / height - h / 2, -1, 2),
        };
        if (area) {
            next.w = w;
            next.h = h;
        }
        store.update(id, { position: next, pageLabel: nearestHeadingLabel(rec.el) }, rec);
        // The mark moved: its rectangle has to be measured again.
        this.measuresStale = true;
        if (area) {
            // Moved onto other content: the snapshot no longer matches.
            void this.snapshot(id, {
                x: rect.left + next.x * width,
                y: rect.top + next.y * height,
                width: w * width,
                height: h * height,
            });
        }
    }

    /** The block under a point, with its section record and client rect. */
    private blockAnchorAt(
        x: number,
        y: number,
    ): { rec: SectionRecord; block: HTMLElement; rect: DOMRect } | null {
        const block = blockFromPoint(this.doc, x, y);
        if (!block || !this.sizerEl.contains(block)) return null;
        const rec = this.recordOf(block);
        // A record still filed under the previous file is not an anchor.
        if (!rec || rec.path !== this.store?.path) return null;
        const rect = block.getBoundingClientRect();
        if (!rect.width && !rect.height) return null;
        return { rec, block, rect };
    }

    /* ================================================================ */
    /*  Creating annotations                                             */
    /* ================================================================ */

    private newAnnotation(type: AnnotationJSON["type"]): AnnotationJSON {
        const now = new Date().toISOString();
        return {
            id: generateObjectKey(),
            type,
            color: this.toolColor,
            sortIndex: "",
            pageLabel: "",
            text: "",
            comment: "",
            tags: [],
            dateCreated: now,
            dateModified: now,
            authorName: "",
            position: { type: "TextQuote", fragments: [] },
        };
    }

    /** Selection-popup swatch / armed text tool: annotate the selection. */
    createFromSelection(color: string, type: AnnotationMode = this.annotMode): void {
        const store = this.store;
        const selection = this.win.getSelection();
        if (
            !store ||
            !selection ||
            selection.isCollapsed ||
            selection.rangeCount === 0
        ) {
            return;
        }
        const range = selection.getRangeAt(0);
        if (!this.previewEl.contains(range.commonAncestorContainer)) return;
        const text = getRangeText(range);
        if (!text.trim()) return;

        // Split the selection along the sections it crosses — each piece
        // anchors inside its own section.
        const fragments: TextQuoteFragment[] = [];
        const known = new Map<SectionRecord, KnownPart[]>();
        let label = "";
        for (const child of Array.from(this.sizerEl.children)) {
            if (child.nodeType !== 1) continue;
            const section = child as HTMLElement;
            const rec = this.records.get(section);
            if (!rec || rec.path !== store.path) continue;
            if (!range.intersectsNode(section)) continue;
            let start = 0;
            let end = rec.text.length;
            if (section.contains(range.startContainer)) {
                const offset = canonicalOffsetOf(
                    rec.units,
                    range.startContainer,
                    range.startOffset,
                    true,
                );
                if (offset === null) continue;
                start = offset;
            }
            if (section.contains(range.endContainer)) {
                const offset = canonicalOffsetOf(
                    rec.units,
                    range.endContainer,
                    range.endOffset,
                    false,
                );
                if (offset === null) continue;
                end = offset;
            }
            if (end <= start || !rec.text.slice(start, end).trim()) continue;
            if (fragments.length >= MAX_FRAGMENTS) break;
            known.set(rec, [...(known.get(rec) ?? []), { index: fragments.length, start, end }]);
            fragments.push({
                line: rec.lineStart,
                text: rec.text.slice(start, end),
                offset: start,
            });
            label ||= nearestHeadingLabel(section);
        }
        if (fragments.length === 0) return;

        const ann = this.newAnnotation(type);
        ann.color = color;
        ann.text = text;
        ann.pageLabel = label;
        ann.position = { type: "TextQuote", fragments };
        selection.removeAllRanges();
        this.floating.hideSelection();
        store.add(ann, known);
        // Like the engine: a highlight made with the mouse is not selected
        // and opens no popup.
        this.pendingPopup = null;
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /** Note tool: a click places a note icon on the block under it. */
    private placeNote(x: number, y: number): void {
        const store = this.store;
        const anchor = this.blockAnchorAt(x, y);
        if (!store || !anchor) return;
        const { rec, block, rect } = anchor;
        const ann = this.newAnnotation("note");
        ann.pageLabel = nearestHeadingLabel(rec.el);
        ann.position = {
            type: "BlockAnchor",
            line: rec.lineStart,
            block: blockSignature(block),
            x: clamp((x - rect.left) / (rect.width || 1), -1, 2),
            y: clamp((y - rect.top) / (rect.height || 1), -1, 2),
        };
        store.add(ann);
        if (this.host.autoDisableTools()) this.setTool("pointer");
        // Engine behavior: the new note is selected and its popup opens
        // with the comment focused.
        this.selected = new Set([ann.id]);
        this.pendingPopup = { id: ann.id, focus: true };
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /** Area tool: drag a rectangle over the visible content. */
    private drawArea(ev: PointerEvent): void {
        const start = { x: ev.clientX, y: ev.clientY };
        const draft = mkEl(this.doc, "div", "zr-area-draft");
        const visible = this.visibleRect();
        const draw = (cx: number, cy: number): Box => {
            const left = clamp(Math.min(start.x, cx), visible.left, visible.right);
            const top = clamp(Math.min(start.y, cy), visible.top, visible.bottom);
            const right = clamp(Math.max(start.x, cx), visible.left, visible.right);
            const bottom = clamp(Math.max(start.y, cy), visible.top, visible.bottom);
            const m = this.metrics();
            if (m) {
                const a = this.toContentPoint(left, top, m);
                const b = this.toContentPoint(right, bottom, m);
                this.place(draft, { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
            }
            return { left, top, right, bottom, width: right - left, height: bottom - top };
        };
        runDragGesture({
            initialEvent: ev,
            captureEl: this.previewEl,
            onStart: () => {
                this.layer.append(draft);
                draw(ev.clientX, ev.clientY);
            },
            onMove: (e) => draw(e.clientX, e.clientY),
            onFinish: (e, moved) => {
                draft.remove();
                if (!moved) return;
                const rect = draw(e.clientX, e.clientY);
                if (rect.width < AREA_MIN_SIZE_PX || rect.height < AREA_MIN_SIZE_PX) return;
                if (this.host.autoDisableTools()) this.setTool("pointer");
                void this.createArea(rect);
            },
        });
    }

    /** The part of the preview that is on screen (client coordinates). */
    private visibleRect(): Box {
        const r = this.previewEl.getBoundingClientRect();
        const right = r.left + this.previewEl.clientWidth;
        const bottom = r.top + this.previewEl.clientHeight;
        return { left: r.left, top: r.top, right, bottom, width: right - r.left, height: bottom - r.top };
    }

    /** An area annotation for a drawn rectangle: snapshot, then commit. */
    private async createArea(rect: Box): Promise<void> {
        const store = this.store;
        const anchor = this.blockAnchorAt(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
        );
        if (!store || !anchor) return;
        const shot = await captureRegion(this.win, {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
        });
        if (this.destroyed || this.store !== store) return;
        const { rec, block, rect: blockRect } = anchor;
        const width = blockRect.width || 1;
        const height = blockRect.height || 1;
        const ann = this.newAnnotation("image");
        ann.pageLabel = nearestHeadingLabel(rec.el);
        ann.position = {
            type: "BlockAnchor",
            line: rec.lineStart,
            block: blockSignature(block),
            x: (rect.left - blockRect.left) / width,
            y: (rect.top - blockRect.top) / height,
            w: rect.width / width,
            h: rect.height / height,
        };
        if (shot.ok) {
            ann.image = shot.dataUrl;
            void this.persistSnapshot(ann);
        } else {
            new Notice(`区域截图失败：${shot.reason}`);
        }
        // Like the engine: an area made with the mouse is not selected.
        store.add(ann);
        this.scheduleSync();
        this.host.stateChanged(this);
    }

    /** Re-take the snapshot of a moved area (it is on screen right now). */
    private async snapshot(id: string, rect: CaptureRegion): Promise<void> {
        const ann = this.store?.get(id);
        if (!ann || ann.type !== "image") return;
        const shot = await captureRegion(this.win, rect);
        if (!this.store?.get(id)) return;
        if (shot.ok) {
            ann.image = shot.dataUrl;
            this.store.touch();
            void this.persistSnapshot(ann);
        }
    }

    private async persistSnapshot(ann: AnnotationJSON): Promise<void> {
        if (!ann.image) return;
        try {
            await saveAnnotationImage(ann.image, ann.id);
        } catch (error) {
            zrWarn("cannot save area snapshot", error);
        }
    }

    /* ================================================================ */
    /*  Public API (sidebar, manager, commands)                          */
    /* ================================================================ */

    get selection(): ReadonlySet<string> {
        return this.selected;
    }

    get toolState(): Tool {
        return this.tool;
    }

    setTool(tool: Tool): void {
        // A disabled pair of tools cannot be armed by any entry point.
        if ((tool === "note" || tool === "area") && !this.features.noteArea) {
            tool = "pointer";
        }
        if (this.tool === tool) return;
        this.tool = tool;
        this.previewEl.classList.toggle("zr-tool-note", tool === "note");
        this.previewEl.classList.toggle("zr-tool-area", tool === "area");
        if (tool !== "pointer") this.floating.hideSelection();
        this.toolbar?.sync();
        this.host.stateChanged(this);
    }

    toggleTool(tool: Exclude<Tool, "pointer">): void {
        this.setTool(this.tool === tool ? "pointer" : tool);
    }

    /** The toolbar's color dropdown (engine color context menu). */
    pickToolColor(): void {
        const button = this.toolbar?.el.querySelector<HTMLElement>(".zr-toolbar-dropdown-button");
        if (!button) return;
        const r = button.getBoundingClientRect();
        this.openMenuAt({ x: r.left, y: r.bottom + 4 }, (menu) => {
            this.addColorRow(menu, this.toolColor, (color) => {
                this.toolColor = color;
                saveColorPref(color);
                this.toolbar?.sync();
            });
        });
    }

    toggleShown(): void {
        this.shown = !this.shown;
        this.layer.classList.toggle("is-hidden", !this.shown);
        this.toolbar?.sync();
    }

    /** Reflect the sidebar's open state on the toolbar button. */
    syncToolbar(): void {
        this.toolbar?.sync();
    }

    /** Sidebar click: bring the annotation into view and select it. */
    navigateTo(id: string, open = false): boolean {
        const store = this.store;
        const ann = store?.get(id);
        if (!store || !ann) return false;
        this.host.reveal(this);
        // Annotations live in reading mode; a source-mode pane is switched.
        if (this.view.getMode() !== "preview") void this.view.setMode(this.view.previewMode);
        this.floating.closeAnnotation();
        this.floating.hideSelection();
        this.setHover(null);
        this.selected = new Set([id]);
        const g = this.geoms.get(id);
        const m = this.metrics();
        if (g?.bbox && m) {
            this.pendingNav = null;
            this.scrollIntoView(g, m);
            if (open) this.openPopup(id, true);
        } else {
            // Jump by source line; the section renders there, the anchor
            // resolves, and the next sync centers it precisely (afterSync).
            const line = store.displayLine(id);
            if (line < 0) {
                new Notice("未能定位该批注在原文中的位置");
                this.scheduleSync();
                this.host.stateChanged(this);
                return false;
            }
            // Jump by source line; the section renders there, the anchor
            // resolves, and the next sync centers it precisely (afterSync).
            const now = performance.now();
            this.pendingNav = {
                id,
                until: now + NAV_TIMEOUT_MS,
                open,
                nextJump: now + NAV_RETRY_MS,
            };
            this.view.previewMode.applyScroll(line);
        }
        this.scheduleSync();
        this.host.stateChanged(this);
        return true;
    }

    /** Context menu of one annotation (popup ⋯ button, right-click). */
    openAnnotationMenu(id: string, anchor: HTMLElement): void {
        const r = anchor.getBoundingClientRect();
        this.openMenuAt({ x: r.left, y: r.bottom + 4 }, (menu) =>
            this.fillAnnotationMenu(menu, id),
        );
    }

    /** Context menu for a sidebar selection (one or many annotations). */
    openAnnotationsMenu(ids: readonly string[], at: { x: number; y: number }): void {
        const store = this.store;
        if (!store || ids.length === 0) return;
        this.openMenuAt(at, (menu) => {
            if (ids.length === 1) {
                this.fillAnnotationMenu(menu, ids[0]!);
                return;
            }
            const colors = new Set(ids.map((id) => store.get(id)?.color));
            if (colors.size === 1) {
                this.addColorRow(menu, [...colors][0] ?? DEFAULT_ANNOTATION_COLOR, (color) => {
                    for (const id of ids) store.update(id, { color });
                });
            }
            menu.addSeparator();
            menu.addItem((item) =>
                item
                    .setTitle(`删除 ${ids.length} 条批注`)
                    .setIcon("trash")
                    .onClick(() => {
                        this.selected.clear();
                        store.remove(ids);
                    }),
            );
        });
    }

    private fillAnnotationMenu(menu: Menu, id: string): void {
        const store = this.store;
        const ann = store?.get(id);
        if (!store || !ann) return;
        this.addColorRow(menu, ann.color ?? DEFAULT_ANNOTATION_COLOR, (color) =>
            store.update(id, { color }),
        );
        if (isTextType(ann.type)) {
            menu.addItem((item) =>
                item
                    .setTitle(ann.type === "highlight" ? "转换为下划线" : "转换为高亮")
                    .setIcon(ann.type === "highlight" ? "zotero-underline" : "zotero-highlight")
                    .onClick(() =>
                        store.update(id, {
                            type: ann.type === "highlight" ? "underline" : "highlight",
                        }),
                    ),
            );
        }
        menu.addItem((item) =>
            item.setTitle("编辑标签…").setIcon("tag").onClick(() => {
                if (!store.get(id)) return;
                new TagEditModal(this.app, {
                    itemTitle: ann.text ?? "",
                    initialTags: (ann.tags ?? []).map((tag) => ({ tag: tag.name })),
                    suggestions: this.tagSuggestions(),
                    onSave: (tags) => {
                        store.update(id, {
                            tags: tags.map((tag) => ({ name: tag.tag })),
                        });
                    },
                }).open();
            }),
        );
        menu.addSeparator();
        menu.addItem((item) =>
            item.setTitle("删除批注").setIcon("trash").onClick(() => {
                this.selected.delete(id);
                store.remove([id]);
            }),
        );
    }

    /** Engine color context menu: one row of swatches as a menu item. */
    private addColorRow(
        menu: Menu,
        current: string,
        onPick: (color: string) => void,
    ): void {
        menu.addItem((item) => {
            const dom = item.dom;
            dom.replaceChildren();
            // In Obsidian's own menu, outside the toolbar: the scope brings
            // the button reset along.
            dom.classList.add("zr-scope", "zr-menu-colors");
            for (const [name, color] of ANNOTATION_COLORS) {
                const button = mkButton(this.doc, "zr-toolbar-button zr-color-button", name);
                button.classList.toggle("active", color === current);
                appendSwatchIcon(this.doc, button, color);
                button.addEventListener("click", () => {
                    menu.hide();
                    onPick(color);
                });
                dom.append(button);
            }
        });
    }

    private openMenuAt(at: { x: number; y: number }, fill: (menu: Menu) => void): void {
        const menu = new Menu();
        fill(menu);
        menu.showAtPosition(at);
    }

    /* ================================================================ */
    /*  FloatingHost                                                     */
    /* ================================================================ */

    getAnnotation(id: string): AnnotationJSON | undefined {
        return this.store?.get(id);
    }

    mode(): AnnotationMode {
        return this.annotMode;
    }

    setMode(mode: AnnotationMode): void {
        this.annotMode = mode;
        saveModePref(mode);
        this.floating.syncMode();
    }

    updateAnnotation(id: string, patch: Partial<AnnotationJSON>): void {
        this.store?.update(id, patch);
    }

    setTags(id: string, tags: Array<{ name: string; color?: string }>): void {
        this.store?.update(id, { tags });
    }

    tagSuggestions(): string[] {
        return this.host.tagSuggestions();
    }

    annotationLabel(annotation: AnnotationJSON): string {
        const label = annotation.pageLabel?.trim();
        if (label) return label;
        const line = this.store?.displayLine(annotation.id) ?? -1;
        return line >= 0 ? `第 ${line + 1} 行` : "—";
    }

    /** The annotation popup opened for `id`, or closed. */
    onPopupState(id: string | undefined): void {
        this.selected = id ? new Set([id]) : new Set();
        this.paintStale = true;
        this.scheduleSync();
        this.host.stateChanged(this);
    }
}
