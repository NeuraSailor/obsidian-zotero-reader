/**
 * Regression harness for the native Markdown annotations.
 *
 * The real controller, store, popups and annotations pane run against the
 * fake reading-mode renderer (see fake-renderer.ts) inside a page that has
 * Obsidian's DOM structure and stylesheet. Scenarios are driven through
 * `window.harness` (see the `Harness` interface) and asserted by `run()`.
 *
 * Build with `npm run build:harness`, then open scripts/harness/dist/index.html
 * through a local static server and call `await harness.run()` in the console.
 */

import type { App, MarkdownView } from "obsidian";

import type { AnnotationJSON } from "../../src/types/zotero-reader";
import { ReadingAnnotations } from "../../src/markdown/annotation-controller";
import type { ControllerHost } from "../../src/markdown/annotation-controller";
import { AnnotationStore } from "../../src/markdown/annotation-store";
import type { MarkdownFeatures } from "../../src/settings/types";
import { FakeRenderer } from "./fake-renderer";

/* ================================================================ */
/*  Types of the public harness API                                  */
/* ================================================================ */

export interface Painted {
    id: string;
    type: string;
    hover: boolean;
    selected: boolean;
    /** Painted marks, content coordinates (px inside the scroller). */
    marks: Array<{ cls: string; left: number; top: number; width: number; height: number }>;
}

export interface PopupInfo {
    cls: string;
    left: number;
    top: number;
    width: number;
    height: number;
    arrow: string;
    /** Comment editor text. */
    comment: string;
    label: string;
}

export interface CardInfo {
    id: string;
    label: string;
    selected: boolean;
    unlocated: boolean;
    top: number;
    type: string;
}

export interface TestResult {
    name: string;
    ok: boolean;
    detail?: string;
}

/** The sidebar's layout in the first pane, as laid out right now. */
export interface SidebarLayout {
    open: boolean;
    /** Overlaying the text (narrow view) or beside it. */
    narrow: boolean;
    sidebarLeft: number;
    sidebarWidth: number;
    previewLeft: number;
    previewWidth: number;
    hostWidth: number;
}

export interface Harness {
    run(): Promise<TestResult[]>;
    /**
     * A populated page to look at: highlights, an underline, a note, a
     * comment, tags.
     */
    demo(kind?: "popup" | "selection" | "marks" | "menu" | "sidebar" | "dark"): Promise<void>;
    /**
     * Reopen the note (a fresh view); `text` replaces the sample note. With
     * `late` the view finishes rendering before the plugin attaches to it.
     */
    open(text?: string, late?: boolean): Promise<void>;
    /** The same view shows another file (as when the leaf's file changes). */
    openFile(path: string, text: string): Promise<void>;
    openSecondPane(): Promise<void>;
    closeSecondPane(): void;
    setText(text: string): Promise<void>;
    rerender(): Promise<void>;
    settled(): Promise<void>;
    annotations(): AnnotationJSON[];
    highlight(text: string, color?: string, type?: string): Promise<string | null>;
    /** Highlight `text` where it occurs inside the `within` passage. */
    highlightWithin(within: string, text: string): Promise<string | null>;
    select(text: string): boolean;
    clickSelector(selector: string, modifiers?: { ctrlKey?: boolean }): boolean;
    hoverText(text: string): Promise<void>;
    clickText(text: string): Promise<void>;
    navigate(id: string, open?: boolean): Promise<boolean>;
    noteAtText(text: string, nth?: number): Promise<string | null>;
    dragNote(id: string, dx: number, dy: number): Promise<void>;
    area(x: number, y: number, width: number, height: number): Promise<string | null>;
    scrollTo(top: number): Promise<void>;
    scrollToLine(line: number): Promise<void>;
    scrollToText(text: string): Promise<void>;
    scrollTop(): number;
    /** The source line at the top of the scroller (the fake preview's getScroll). */
    scrollLine(): number | null;
    setSourceMode(on: boolean): Promise<void>;
    setWidth(width: number): Promise<void>;
    painted(): Painted[];
    attached(): Array<{ lineStart: number; lineEnd: number }>;
    /** Every section of the fake renderer — diagnostics while developing. */
    sections(): Array<{
        lineStart: number;
        rendered: boolean;
        computed: boolean;
        height: number;
        attached: boolean;
        offsetTop: number;
    }>;
    /** The note as the fake renderer holds it — diagnostics while developing. */
    text(): string;
    /** The scenario running now (null when idle) and those finished so far. */
    progress(): { running: string | null; done: TestResult[] };
    selectionPopup(): PopupInfo | null;
    popup(): PopupInfo | null;
    sidebarCards(): CardInfo[];
    /** Which pane the sidebar shows: "annotations" or "outline". */
    sidebarView(): string;
    /** The outline's items in reading order (a folded branch's children omitted). */
    outline(): Array<{
        title: string;
        line: number;
        depth: number;
        active: boolean;
        expanded: boolean;
        unmatched: boolean;
        foldable: boolean;
    }>;
    /** Open or close the sidebar from the toolbar's toggle button. */
    toggleSidebar(open: boolean): Promise<void>;
    /** Turn components off (or on) and rebuild the controller, like the settings do. */
    setFeatures(partial: Partial<MarkdownFeatures>): Promise<void>;
    sidebarLayout(): SidebarLayout | null;
    /** Drag the sidebar's edge as a pointer would. */
    resizeSidebar(toWidth: number): Promise<void>;
    toolbarState(): { tool: string; shown: boolean };
    setTool(tool: string): void;
    /** Client rect of a text's occurrence on the page (`nth`, the first by default). */
    textRect(text: string, nth?: number): DOMRect | null;
    /** Presses that reached Obsidian's reading view from toolbar or marks. */
    leakedPresses(): number;
    injectLegacy(text: string, type: string): void;
    remeasure(): unknown[];
    debug(id: string): unknown;
}

/* ================================================================ */
/*  State                                                            */
/* ================================================================ */

interface Pane {
    controller: ReadingAnnotations;
    renderer: FakeRenderer;
    /** The file the view shows. */
    path: string;
    view: unknown;
    leaf: HTMLElement;
    readingView: HTMLElement;
    previewEl: HTMLElement;
    mode: "preview" | "source";
}

const NOTE = "notes/电机学.md";
/** What the next pane shows: the sample note unless a scenario says otherwise. */
let openingText: string | null = null;
const sidecar = new Map<string, AnnotationJSON[]>();
const saveCounts = new Map<string, number>();
const stores = new Map<string, AnnotationStore>();
let panes: Pane[] = [];
let leakedPresses = 0;
/** The Markdown component switches the controllers are built from. */
let features: MarkdownFeatures = {
    toolbar: true,
    sidebar: true,
    outline: true,
    palette: true,
    popup: true,
    noteArea: true,
};

/** The note under test: long enough to push sections out of the window. */
export function sampleNote(): string {
    const lines = [
        "# 电机学笔记",
        "",
        "变压器是利用电磁感应原理，把一种电压等级的交流电能变换成另一种电压等级的交流电能的电气设备。",
        "",
        "## 第一章 变压器的基本原理",
        "",
        "本章介绍变压器的基本原理与等效电路，并说明铁芯、绕组的作用。",
        "",
        "- 铁芯：磁路的主体，由硅钢片叠成",
        "- 绕组：电路的部分，分为高压侧和低压侧",
        "- 油箱：容纳绝缘油，起散热作用",
        "",
        "| 部件 | 材料 | 作用 |",
        "| --- | --- | --- |",
        "| 铁芯 | 硅钢片 | 导磁 |",
        "| 绕组 | 铜 | 导电 |",
        "",
        "感应电动势由电磁感应定律给出：",
        "",
        "$$ e = -N \\frac{d\\Phi}{dt} $$",
        "",
        "其中磁通 $\\Phi_m$ 与励磁电流成正比。",
        "",
        "```text",
        "U1 / U2 ≈ N1 / N2",
        "```",
        "",
        "> 引用：变压器在电力系统中用于升高或降低电压。",
        "",
    ];
    for (let k = 1; k <= 40; k++) {
        lines.push(
            `填充段落 ${k}：这一段没有实际含义，只是用来把后面的内容推到视口之外，以便验证阅读模式的惰性渲染与批注的重绘行为。编号 ${k}。`,
            "",
        );
    }
    lines.push(
        "## 第二章 变压器的运行特性",
        "",
        "变压器负载运行时，二次侧电流随负载变化，一次侧电流也随之改变。",
        "",
        "外特性曲线描述了二次电压随负载电流变化的关系，电压变化率是重要的性能指标。",
        "",
        "效率特性表明，当可变损耗等于不变损耗时变压器效率最高。",
        "",
        "## 总结",
        "",
        "这是全文最后一段，用于验证滚动到远处之后的重新挂载与定位。",
        "",
    );
    return lines.join("\n");
}

const sidecarIO = (path: string) => ({
    load: async (): Promise<AnnotationJSON[]> =>
        structuredClone(sidecar.get(path) ?? []) as AnnotationJSON[],
    save: async (list: AnnotationJSON[]): Promise<void> => {
        sidecar.set(path, structuredClone(list) as AnnotationJSON[]);
        saveCounts.set(path, (saveCounts.get(path) ?? 0) + 1);
    },
});

/** The headings of a pane's text, as Obsidian's metadata cache reports them. */
function headingsOf(path: string): unknown[] {
    const pane = panes.find((item) => item.path === path);
    if (!pane) return [];
    const headings: unknown[] = [];
    let fenced = false;
    pane.renderer.text.split("\n").forEach((line, index) => {
        if (/^\s*```/.test(line)) {
            fenced = !fenced;
            return;
        }
        if (fenced) return;
        const match = /^(#{1,6})\s+(.*)$/.exec(line);
        if (!match) return;
        headings.push({
            heading: match[2]!.trim(),
            level: match[1]!.length,
            position: {
                start: { line: index, col: 0, offset: 0 },
                end: { line: index, col: 0, offset: 0 },
            },
        });
    });
    return headings;
}

const host: ControllerHost = {
    app: {
        metadataCache: {
            getFileCache: (file: { path: string }) => ({ headings: headingsOf(file.path) }),
        },
    } as unknown as App,
    openStore: async (path: string): Promise<AnnotationStore> => {
        let store = stores.get(path);
        if (!store) {
            store = await AnnotationStore.open(path, sidecarIO(path), window);
            stores.set(path, store);
        }
        return store;
    },
    releaseRecord: (rec) => {
        stores.get(rec.path)?.drop(rec);
    },
    tagSuggestions: () => ["考点"],
    autoDisableTools: () => false,
    markdownFeatures: () => ({ ...features }),
    ensureAreaImage: async () => {},
    sidebarChanged: () => {
        for (const pane of panes) pane.controller.applySidebar();
    },
    reveal: () => {},
    stateChanged: (controller) => controller.refreshSidebar(),
};

/* ================================================================ */
/*  An Obsidian-looking shell                                        */
/* ================================================================ */

function el(tag: string, className: string, parent?: HTMLElement): HTMLElement {
    const node = document.createElement(tag);
    node.className = className;
    parent?.append(node);
    return node;
}

function buildPane(
    parent: HTMLElement,
): Omit<Pane, "controller" | "renderer" | "mode" | "path" | "view"> {
    const leaf = el("div", "workspace-leaf mod-active", parent);
    leaf.style.flex = "1 1 auto";
    leaf.style.minWidth = "0";
    const content = el("div", "workspace-leaf-content", leaf);
    content.dataset.type = "markdown";
    const header = el("div", "view-header", content);
    const title = el("div", "view-header-title", header);
    el("div", "view-header-title-parent", title);
    el("div", "view-header-title-text", title).textContent = "电机学";
    el("div", "view-actions", header);
    const viewContent = el("div", "view-content", content);
    viewContent.style.height = "100%";
    const readingView = el("div", "markdown-reading-view", viewContent);
    readingView.style.width = "100%";
    readingView.style.height = "100%";
    const previewEl = el(
        "div",
        "markdown-preview-view markdown-rendered node-insert-event",
        readingView,
    );
    const sizer = el("div", "markdown-preview-sizer markdown-preview-section", previewEl);
    const pusher = el("div", "markdown-preview-pusher", sizer);
    pusher.style.width = "1px";
    pusher.style.height = "0.1px";

    // Scroll events ride on rendering frames, and an occluded page produces
    // none: a smooth scroll never animates and the virtual window plus the
    // plugin never hear about programmatic scrolling. Land instantly and
    // dispatch the scroll event ourselves.
    const nativeScrollTo = previewEl.scrollTo.bind(previewEl);
    previewEl.scrollTo = ((options?: ScrollToOptions) => {
        if (options && typeof options.top === "number") {
            previewEl.scrollTop = options.top;
            previewEl.dispatchEvent(new Event("scroll"));
            return;
        }
        return nativeScrollTo(options);
    }) as typeof previewEl.scrollTo;

    // Obsidian's double-click detector lives on the reading view; count
    // the presses our chrome lets through to it.
    for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
        readingView.addEventListener(type, (event) => {
            const target = event.target as HTMLElement;
            if (target.closest(".zr-toolbar, .zr-note, .zr-area, .zr-sidebar")) leakedPresses++;
        });
    }
    return { leaf, readingView, previewEl };
}

function buildShell(): void {
    // The vault's appearance, as Obsidian applies it (written by the build).
    const appearance =
        (window as unknown as { __appearance?: Record<string, unknown> }).__appearance ?? {};
    const skin = (window as unknown as { __gardenSkin?: string | null }).__gardenSkin;
    document.body.classList.add(
        appearance.theme === "moonstone" ? "theme-light" : "theme-dark",
        "native-scrollbars",
    );
    if (skin) document.body.dataset.gardenSkin = skin;
    if (appearance.accentColor) {
        // Obsidian stores the accent as hue / saturation / lightness on the body.
        const hex = String(appearance.accentColor).replace("#", "");
        const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
        const max = Math.max(r!, g!, b!);
        const min = Math.min(r!, g!, b!);
        const light = (max + min) / 2;
        const delta = max - min;
        const sat = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
        let hue = 0;
        if (delta > 0) {
            if (max === r) hue = 60 * (((g! - b!) / delta) % 6);
            else if (max === g) hue = 60 * ((b! - r!) / delta + 2);
            else hue = 60 * ((r! - g!) / delta + 4);
        }
        document.body.style.setProperty("--accent-h", String(Math.round(hue)));
        document.body.style.setProperty("--accent-s", `${Math.round(sat * 100)}%`);
        document.body.style.setProperty("--accent-l", `${Math.round(light * 100)}%`);
    }
    if (appearance.baseFontSize) {
        document.body.style.setProperty("--font-text-size", `${appearance.baseFontSize}px`);
    }
    if (appearance.textFontFamily) {
        document.body.style.setProperty("--font-text-override", `'${appearance.textFontFamily}'`);
    }
    if (appearance.interfaceFontFamily) {
        document.body.style.setProperty("--font-interface-override", `'${appearance.interfaceFontFamily}'`);
    }

    const app = el("div", "app-container", document.body);
    const workspace = el("div", "workspace", app);
    const root = el("div", "workspace-split mod-horizontal mod-root", workspace);
    const panesHost = el("div", "workspace-split mod-vertical", root);
    panesHost.style.flex = "1 1 auto";
    panesHost.style.minWidth = "0";
    (window as unknown as { __panesHost: HTMLElement }).__panesHost = panesHost;
}

/* ================================================================ */
/*  Views                                                            */
/* ================================================================ */

function createPane(): Pane {
    const shell = buildPane(
        (window as unknown as { __panesHost: HTMLElement }).__panesHost,
    );
    const renderer = new FakeRenderer(shell.previewEl, NOTE);
    renderer.setText(openingText ?? sampleNote());
    const pane = { ...shell, renderer, mode: "preview", path: NOTE } as Pane;
    const view = {
        contentEl: shell.leaf.querySelector(".view-content"),
        file: {
            get path(): string {
                return pane.path;
            },
            name: NOTE,
            basename: "电机学",
            extension: "md",
        },
        getMode: () => pane.mode,
        setMode: (subView: unknown) => {
            pane.mode = subView === view.previewMode ? "preview" : "source";
            shell.readingView.style.display = pane.mode === "preview" ? "" : "none";
            renderer.queueRender();
        },
        previewMode: {
            renderer,
            applyScroll: (line: number) => renderer.applyScroll(line),
            getScroll: () => renderer.getScroll(),
            rerender: () => renderer.rerender(),
        },
        leaf: null,
    };
    pane.view = view;
    return pane;
}

/** The plugin attaches to a view: its sections reach it through the post-processor. */
function attach(pane: Pane): void {
    const controller = new ReadingAnnotations(pane.view as unknown as MarkdownView, host);
    pane.controller = controller;
    pane.renderer.postProcessors.push((context) => {
        const info = context.getSectionInfo(context.el);
        if (!info) return;
        controller.recordSection(context.el, context.sourcePath, info.lineStart, info.lineEnd);
    });
    controller.start();
}

function destroyPanes(): void {
    for (const pane of panes) {
        // A pane that is still waiting for the plugin to attach has none.
        (pane as { controller?: ReadingAnnotations }).controller?.destroy();
        pane.leaf.remove();
    }
    panes = [];
}

/** Every store forgotten and every sidecar emptied, as after a plugin reload. */
function resetStores(): void {
    for (const store of stores.values()) store.dispose();
    stores.clear();
    sidecar.clear();
    saveCounts.clear();
    // The reader's own sidebar state starts over too.
    localStorage.removeItem("zr-sidebar-open");
    localStorage.removeItem("zr-sidebar-width");
}

/** Forget the note's in-memory store, as a plugin reload does. */
async function reloadStore(): Promise<void> {
    const store = stores.get(NOTE);
    if (!store) return;
    await store.flush();
    store.dispose();
    stores.delete(NOTE);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const frames = (count = 3): Promise<void> =>
    new Promise((resolve) => {
        const step = (left: number): void =>
            left > 0 ? requestAnimationFrame(() => step(left - 1)) : resolve();
        step(count);
    });

async function settle(): Promise<void> {
    await Promise.all(panes.map((pane) => pane.renderer.settled()));
    await frames();
    // The controller coalesces its repaint on an animation frame of its own;
    // run it here too, so a wait always ends with the overlay up to date —
    // even when frames are slow.
    for (const pane of panes) {
        (pane as { controller?: ReadingAnnotations }).controller?.sync();
    }
}

/* ================================================================ */
/*  Text lookup and input                                            */
/* ================================================================ */

/** The DOM range of a text's first occurrence among the attached sections. */
function findRange(text: string, nth = 0): Range | null {
    const previewEl = panes[0]!.previewEl;
    const walker = document.createTreeWalker(previewEl, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
            node.parentElement?.closest(".zr-layer") ||
            node.parentElement?.closest(".markdown-preview-pusher")
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT,
    });
    const nodes: Text[] = [];
    let all = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push(node as Text);
        all += (node as Text).data;
    }
    let from = -1;
    for (let k = 0; k <= nth; k++) {
        from = all.indexOf(text, from + 1);
        if (from === -1) return null;
    }
    const locate = (index: number): [Node, number] => {
        let seen = 0;
        for (const node of nodes) {
            if (index < seen + node.data.length) return [node, index - seen];
            seen += node.data.length;
        }
        return [nodes[nodes.length - 1]!, nodes[nodes.length - 1]!.data.length];
    };
    const range = document.createRange();
    const [startNode, startOffset] = locate(from);
    const [endNode, endOffset] = locate(from + text.length);
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
}

/** The DOM range of `text` inside the (unique, single-node) `within` passage. */
function rangeWithin(within: string, text: string): Range | null {
    const outer = findRange(within);
    if (!outer || outer.startContainer.nodeType !== 3) return null;
    const node = outer.startContainer as Text;
    const offset = within.indexOf(text);
    if (offset === -1 || !node.data.slice(outer.startOffset).startsWith(within)) return null;
    const range = document.createRange();
    range.setStart(node, outer.startOffset + offset);
    range.setEnd(node, outer.startOffset + offset + text.length);
    return range;
}

function center(rect: DOMRect): { x: number; y: number } {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function pointer(
    target: EventTarget,
    type: string,
    x: number,
    y: number,
    extra: PointerEventInit = {},
): void {
    target.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            pointerId: 7,
            pointerType: "mouse",
            isPrimary: true,
            ...extra,
        }),
    );
}

let lastPressTarget: Element | null = null;

/** A press on whatever is at `(x, y)`; `ctrlKey` as when a card is multi-selected. */
const press = (x: number, y: number, ctrlKey = false): void => {
    const target = document.elementFromPoint(x, y) ?? panes[0]!.previewEl;
    lastPressTarget = target;
    const init = { bubbles: true, clientX: x, clientY: y, button: 0, ctrlKey };
    pointer(target, "pointerdown", x, y, { ctrlKey });
    document.dispatchEvent(new MouseEvent("mousedown", init));
    pointer(document, "pointerup", x, y, { ctrlKey });
    target.dispatchEvent(new MouseEvent("click", { ...init, cancelable: true, detail: 1 }));
};

/** Every annotation id, over all files the scenarios opened. */
const allIds = (): Set<string> =>
    new Set([...stores.values()].flatMap((store) => store.list().map((ann) => ann.id)));

const newestId = (before: Set<string>): string | null => {
    for (const store of stores.values()) {
        const id = store.list().map((ann) => ann.id).find((id) => !before.has(id));
        if (id) return id;
    }
    return null;
};

const lineOf = (text: string, needle: string): number => {
    const at = text.indexOf(needle);
    return at === -1 ? -1 : text.slice(0, at).split("\n").length - 1;
};

/* ================================================================ */
/*  Public API                                                       */
/* ================================================================ */

const popupInfo = (selector: string): PopupInfo | null => {
    const popup = document.querySelector<HTMLElement>(selector);
    if (!popup || popup.style.display === "none") return null;
    const label = popup.querySelector(".zr-label")?.textContent ?? "";
    return {
        cls: popup.className,
        left: parseFloat(popup.style.transform.split("(")[1] ?? "0"),
        top: parseFloat(popup.style.transform.split(",")[1] ?? "0"),
        width: popup.offsetWidth,
        height: popup.offsetHeight,
        arrow: [...popup.classList].find((cls) => cls.startsWith("zr-popup-")) ?? "",
        comment: popup.querySelector("textarea")?.value ?? "",
        label,
    };
};

const harness: Harness = {
    async run(): Promise<TestResult[]> {
        return runAll();
    },

    async demo(kind = "popup"): Promise<void> {
        // Every demo starts from an empty note too.
        destroyPanes();
        resetStores();
        await harness.open();
        document.body.classList.toggle("theme-dark", kind === "dark");
        document.body.classList.toggle("theme-light", kind !== "dark");
        const core = (await harness.highlight("变压器是利用电磁感应原理", "#ffd400"))!;
        await harness.highlight("铁芯：磁路的主体", "#ff6666");
        await harness.highlight("绕组：电路的部分", "#5fb236", "underline");
        const law = (await harness.highlight("感应电动势由电磁感应定律给出", "#2ea8e5"))!;
        stores.get(NOTE)!.update(core, {
            comment: "核心定义，必考。注意“电压等级”指的是线电压的有效值。",
            tags: [{ name: "考点" }, { name: "第一章" }],
        });
        stores.get(NOTE)!.update(law, { comment: "与法拉第定律对照记忆" });
        await settle();
        await harness.noteAtText("其中磁通");
        await harness.scrollTo(0);
        if (kind === "popup") await harness.navigate(core, true);
        else if (kind === "selection") {
            harness.select("油箱：容纳绝缘油");
            await wait(400);
        } else if (kind === "menu") {
            harness.clickSelector(".zr-toolbar .zr-toolbar-dropdown-button");
        } else if (kind === "sidebar") {
            await harness.toggleSidebar(true);
        }
        await settle();
    },

    async open(text?: string, late = false): Promise<void> {
        openingText = text ?? null;
        destroyPanes();
        const pane = createPane();
        panes = [pane];
        // The view finished rendering before the plugin attached to it.
        if (late) await settle();
        attach(pane);
        pane.previewEl.scrollTop = 0;
        await settle();
    },

    /** The same view shows another file, as a leaf does when its file changes. */
    async openFile(path: string, text: string): Promise<void> {
        const pane = panes[0]!;
        pane.path = path;
        pane.renderer.sourcePath = path;
        pane.renderer.setText(text);
        pane.previewEl.scrollTop = 0;
        await settle();
    },

    async openSecondPane(): Promise<void> {
        if (panes.length > 1) return;
        const pane = createPane();
        attach(pane);
        panes.push(pane);
        await settle();
    },

    closeSecondPane(): void {
        const pane = panes[1];
        if (!pane) return;
        pane.controller.destroy();
        pane.leaf.remove();
        panes = panes.slice(0, 1);
    },

    async setText(text: string): Promise<void> {
        for (const pane of panes) pane.renderer.setText(text);
        await settle();
    },

    async rerender(): Promise<void> {
        for (const pane of panes) pane.renderer.rerender();
        await settle();
    },

    settled: () => settle(),

    annotations: () => structuredClone(stores.get(NOTE)?.list() ?? []) as AnnotationJSON[],

    async highlight(text: string, color = "#ffd400", type = "highlight"): Promise<string | null> {
        const before = allIds();
        const range = findRange(text);
        if (!range) return null;
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        panes[0]!.controller.createFromSelection(color, type as "highlight");
        await settle();
        return newestId(before);
    },

    async highlightWithin(within: string, text: string): Promise<string | null> {
        const before = allIds();
        const range = rangeWithin(within, text);
        if (!range) return null;
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        panes[0]!.controller.createFromSelection("#ffd400", "highlight");
        await settle();
        return newestId(before);
    },

    select(text: string): boolean {
        const range = findRange(text);
        if (!range) return false;
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return true;
    },

    clickSelector(selector: string, modifiers?: { ctrlKey?: boolean }): boolean {
        const target = document.querySelector<HTMLElement>(selector);
        if (!target) return false;
        const { x, y } = center(target.getBoundingClientRect());
        press(x, y, modifiers?.ctrlKey);
        return true;
    },

    async hoverText(text: string): Promise<void> {
        const rect = this.textRect(text);
        if (!rect) return;
        const { x, y } = center(rect);
        const target = document.elementFromPoint(x, y) ?? panes[0]!.previewEl;
        pointer(target, "pointermove", x, y);
        await frames();
    },

    async clickText(text: string): Promise<void> {
        const rect = this.textRect(text);
        if (!rect) return;
        // The first third of the first line — inside the highlight.
        const x = rect.left + Math.min(rect.width / 3, 12);
        const y = rect.top + rect.height / 2;
        press(x, y);
        await frames();
    },

    async navigate(id: string, open = false): Promise<boolean> {
        const ok = panes[0]!.controller.navigateTo(id, open);
        await wait(900);
        await settle();
        return ok;
    },

    async noteAtText(text: string, nth = 0): Promise<string | null> {
        const rect = this.textRect(text, nth);
        if (!rect) return null;
        const before = allIds();
        panes[0]!.controller.setTool("note");
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const target = document.elementFromPoint(x, y) ?? panes[0]!.previewEl;
        pointer(target, "pointerdown", x, y);
        pointer(document, "pointerup", x, y);
        panes[0]!.controller.setTool("pointer");
        await settle();
        return newestId(before);
    },

    async dragNote(id: string, dx: number, dy: number): Promise<void> {
        const note = document.querySelector<HTMLElement>(`.zr-group[data-id="${id}"] .zr-note`);
        if (!note) return;
        const { x, y } = center(note.getBoundingClientRect());
        pointer(note, "pointerdown", x, y);
        pointer(document, "pointermove", x + dx / 2, y + dy / 2);
        pointer(document, "pointermove", x + dx, y + dy);
        pointer(document, "pointerup", x + dx, y + dy);
        await settle();
    },

    async area(x: number, y: number, width: number, height: number): Promise<string | null> {
        const before = allIds();
        panes[0]!.controller.setTool("area");
        const target = document.elementFromPoint(x, y) ?? panes[0]!.previewEl;
        pointer(target, "pointerdown", x, y);
        pointer(document, "pointermove", x + width / 2, y + height / 2);
        pointer(document, "pointermove", x + width, y + height);
        pointer(document, "pointerup", x + width, y + height);
        panes[0]!.controller.setTool("pointer");
        await settle();
        await wait(50);
        return newestId(before);
    },

    async scrollTo(top: number): Promise<void> {
        const previewEl = panes[0]!.previewEl;
        previewEl.scrollTop = top;
        // No rendering frames, no scroll event: announce it (see buildPane).
        previewEl.dispatchEvent(new Event("scroll"));
        await frames();
    },

    /** Put the section that contains source `line` at the top of the view. */
    async scrollToLine(line: number): Promise<void> {
        panes[0]!.renderer.applyScroll(line);
        panes[0]!.previewEl.dispatchEvent(new Event("scroll"));
        await settle();
    },

    /** Scroll so the section holding `text` is in view (it must be rendered). */
    async scrollToText(text: string): Promise<void> {
        await this.scrollToLine(lineOf(panes[0]!.renderer.text, text));
    },

    scrollTop: () => panes[0]!.previewEl.scrollTop,

    scrollLine: (): number | null => panes[0]?.renderer.getScroll() ?? null,

    async setSourceMode(on: boolean): Promise<void> {
        panes[0]!.controller.view.setMode(
            on ? ({} as never) : (panes[0]!.controller.view.previewMode as never),
        );
        await settle();
    },

    async setWidth(width: number): Promise<void> {
        panes[0]!.leaf.style.flex = "0 0 auto";
        panes[0]!.leaf.style.width = `${width}px`;
        await settle();
    },

    painted: (): Painted[] =>
        [...document.querySelectorAll<HTMLElement>(".zr-group")].map((group) => ({
            id: group.dataset.id ?? "",
            type: group.dataset.type ?? "",
            hover: group.classList.contains("is-hover"),
            selected: group.classList.contains("is-selected"),
            marks: [...group.querySelectorAll<HTMLElement>(".zr-hl, .zr-ul, .zr-note, .zr-area")].map(
                (mark) => ({
                    cls: [...mark.classList].filter((cls) => cls.startsWith("zr-") && cls !== "zr-rect").join(" "),
                    left: parseFloat(mark.style.left),
                    top: parseFloat(mark.style.top),
                    width: parseFloat(mark.style.width),
                    height: parseFloat(mark.style.height),
                }),
            ),
        })),

    attached: () => {
        const renderer = panes[0]!.renderer;
        return renderer.sections
            .filter((section) => section.el.isConnected)
            .map((section) => ({ lineStart: section.start.line, lineEnd: section.end.line }));
    },

    sections: () =>
        panes[0]!.renderer.sections.map((section) => ({
            lineStart: section.start.line,
            rendered: section.rendered,
            computed: section.computed,
            height: section.height,
            attached: section.el.isConnected,
            offsetTop: section.el.offsetTop,
        })),

    /** Measure everything afresh right now — diagnostics while developing. */
    remeasure: () => {
        panes[0]!.renderer.remeasure();
        return harness.sections();
    },

    text: (): string => panes[0]!.renderer.text,

    /** The scenario running now (null when idle) and those finished so far. */
    progress: (): { running: string | null; done: TestResult[] } => ({
        running,
        done: results.map((result) => ({ ...result })),
    }),

    /** Where an annotation is resolved (diagnostics while developing). */
    debug: (id: string): unknown => {
        const controller = panes[0]!.controller as unknown as {
            records: Map<HTMLElement, { lineStart: number; parts: Map<string, Array<{ start: number; end: number }>> }>;
            geoms: Map<string, { raw: unknown[] }>;
        };
        const store = stores.get(NOTE) as unknown as {
            partHosts: Map<string, Set<{ el: HTMLElement; lineStart: number }>>;
            blockHosts: Map<string, Set<{ el: HTMLElement; lineStart: number }>>;
        };
        const hostsOf = (hosts: Set<{ el: HTMLElement; lineStart: number }> | undefined) =>
            [...(hosts ?? [])].map((rec) => ({
                line: rec.lineStart,
                attached: rec.el.isConnected,
                sameEl: [...controller.records.keys()].includes(rec.el),
            }));
        return {
            annotation: harness.annotations().find((ann) => ann.id === id)?.position,
            inControllerRecords: [...controller.records.entries()]
                .filter(([, rec]) => rec.parts.has(id))
                .map(([el, rec]) => ({
                    line: rec.lineStart,
                    attached: el.isConnected,
                    spans: rec.parts.get(id)!.map((part) => [part.start, part.end]),
                })),
            storeHosts: hostsOf(store.partHosts.get(`${id}|0`)),
            blockHosts: hostsOf(store.blockHosts.get(id)),
            geomRaw: controller.geoms.get(id)?.raw.length ?? null,
        };
    },

    selectionPopup: () => popupInfo(".zr-selection-popup"),
    popup: () => popupInfo(".zr-annotation-popup"),

    sidebarView: (): string =>
        panes[0]?.readingView.querySelector<HTMLElement>(".zr-sidebar")?.dataset.view ?? "",

    outline: () => [
        ...(panes[0]?.readingView.querySelectorAll<HTMLElement>(".zr-outline-view .item") ?? []),
    ].map((item) => {
        let depth = 0;
        for (
            let el: HTMLElement | null = item;
            el && !el.classList.contains("zr-outline-view");
            el = el.parentElement
        ) {
            if (el.classList.contains("children")) depth++;
        }
        return {
            title: item.querySelector(".title")?.textContent ?? "",
            line: Number(item.dataset.line ?? -1),
            depth,
            active: item.classList.contains("active"),
            expanded: item.classList.contains("expanded"),
            unmatched: item.classList.contains("unmatched"),
            foldable: !!item.querySelector(".toggle svg"),
        };
    }),

    sidebarCards: (): CardInfo[] => {
        const pane = panes[0];
        const sidebar = pane?.readingView.querySelector<HTMLElement>(".zr-sidebar");
        // Closed, the sidebar keeps its last cards in the DOM; they are not
        // what the reader sees.
        if (!sidebar || getComputedStyle(sidebar).display === "none") return [];
        return [...sidebar.querySelectorAll<HTMLElement>(".zr-annotation")].map((card) => ({
            id: card.dataset.id ?? "",
            label: card.querySelector(".zr-label")?.textContent ?? "",
            selected: card.classList.contains("is-selected"),
            unlocated: card.classList.contains("is-unlocated"),
            top: card.offsetTop,
            type: card.querySelector(".zr-icon")?.className.replace("zr-icon zr-icon-", "") ?? "",
        }));
    },

    /**
     * Switch components off (or back on) and rebuild the controller, as a
     * settings change does.
     */
    async setFeatures(partial: Partial<MarkdownFeatures>): Promise<void> {
        features = { ...features, ...partial };
        const pane = panes[0];
        if (!pane) return;
        pane.controller.destroy();
        attach(pane);
        pane.previewEl.scrollTop = 0;
        await settle();
    },

    async toggleSidebar(open: boolean): Promise<void> {
        if (!!document.querySelector(".zr-sidebar-open") !== open) {
            harness.clickSelector(".zr-toolbar .zr-tool-sidebar");
        }
        await settle();
    },

    sidebarLayout: (): SidebarLayout | null => {
        const pane = panes[0];
        if (!pane) return null;
        const sidebar = pane.readingView.querySelector<HTMLElement>(".zr-sidebar");
        if (!sidebar) return null;
        const host = pane.readingView.getBoundingClientRect();
        const preview = pane.previewEl.getBoundingClientRect();
        const box = sidebar.getBoundingClientRect();
        return {
            open: pane.readingView.classList.contains("zr-sidebar-open"),
            narrow: pane.readingView.classList.contains("zr-narrow"),
            sidebarLeft: box.left - host.left,
            sidebarWidth: box.width,
            previewLeft: preview.left - host.left,
            previewWidth: preview.width,
            hostWidth: host.width,
        };
    },

    async resizeSidebar(toWidth: number): Promise<void> {
        const resizer = document.querySelector<HTMLElement>(".zr-sidebar-resizer");
        if (!resizer) return;
        const pane = panes[0]!;
        const host = pane.readingView.getBoundingClientRect();
        const { y } = center(resizer.getBoundingClientRect());
        const x0 = host.left + harness.sidebarLayout()!.sidebarWidth;
        pointer(resizer, "pointerdown", x0, y);
        pointer(document, "pointermove", host.left + toWidth, y);
        pointer(document, "pointerup", host.left + toWidth, y);
        await settle();
    },

    toolbarState: () => ({
        tool:
            [...document.querySelectorAll(".zr-toolbar-tools .zr-toolbar-button.active")]
                .map((button) => [...button.classList].find((cls) => cls.startsWith("zr-tool-")) ?? "")
                .join(" ") ?? "",
        shown: !document.querySelector(".zr-layer")?.classList.contains("is-hidden"),
    }),

    setTool: (tool: string) => panes[0]!.controller.setTool(tool as never),

    textRect(text: string, nth = 0): DOMRect | null {
        const range = findRange(text, nth);
        if (!range) return null;
        // Only the first line's rect.
        return range.getClientRects()[0] ?? null;
    },

    leakedPresses: () => leakedPresses,

    injectLegacy(text: string, type: string): void {
        const existing = sidecar.get(NOTE) ?? [];
        const stamp = "2026-01-01T00:00:00.000Z";
        sidecar.set(NOTE, [
            ...existing,
            {
                id: "LEGACY01",
                type,
                color: "#ff6666",
                sortIndex: "",
                pageLabel: "",
                text,
                comment: "旧版批注",
                tags: [],
                dateCreated: stamp,
                dateModified: stamp,
                authorName: "",
                position: { type: "CssSelector", selector: "#stale > .gone", refinedBy: [] },
            },
            // A PDF next to the note shares the sidecar.
            {
                id: "PDF00001",
                type: "highlight",
                color: "#ffd400",
                sortIndex: "",
                pageLabel: "3",
                text: "PDF 里的一段话",
                comment: "",
                tags: [],
                dateCreated: stamp,
                dateModified: stamp,
                authorName: "",
                position: { pageIndex: 2, rects: [[10, 20, 200, 32]] },
            },
        ] as unknown as AnnotationJSON[]);
        // A fresh store reads the file again on the next open.
        stores.get(NOTE)?.dispose();
        stores.delete(NOTE);
    },
};

/* ================================================================ */
/*  Scenarios                                                        */
/* ================================================================ */

interface Check {
    name: string;
    run(): Promise<string | null>;
}

const near = (a: number, b: number, tolerance = 2.5): boolean => Math.abs(a - b) <= tolerance;

/** Content coordinates of a text's first line, for comparing with marks. */
function contentRectOf(text: string, nth = 0): { x: number; y: number; w: number; h: number } | null {
    const rect = harness.textRect(text, nth);
    if (!rect) return null;
    const preview = panes[0]!.previewEl;
    const origin = preview.getBoundingClientRect();
    return {
        x: rect.left - origin.left + preview.scrollLeft,
        y: rect.top - origin.top + preview.scrollTop,
        w: rect.width,
        h: rect.height,
    };
}

const idBy = (type: string, index = 0): string => {
    const list = harness.annotations().filter((ann) => ann.type === type);
    return list[index]?.id ?? "";
};

const firstLine = (id: string): number => {
    const ann = harness.annotations().find((item) => item.id === id);
    const position = ann?.position as
        | { line?: number; fragments?: Array<{ line: number }> }
        | undefined;
    return position?.fragments?.[0]?.line ?? position?.line ?? -1;
};

const checks: Check[] = [
    {
        name: "打开长笔记：所有节渐进渲染，视口外的节被卸载",
        async run() {
            await harness.open();
            const total = panes[0]!.renderer.sections.length;
            const attached = harness.attached().length;
            if (total < 40) return `too few sections: ${total}`;
            if (!(attached < total)) return `everything attached (${attached}/${total})`;
            if (!panes[0]!.renderer.sections.every((section) => section.rendered)) {
                return "some sections never rendered";
            }
            return null;
        },
    },
    {
        name: "选中即高亮：三处批注（顶部 / 中部 / 底部）都解析，绘制位置贴合文字",
        async run() {
            // A selection can only be made on what is attached.
            await harness.scrollTo(0);
            if (!(await harness.highlight("变压器是利用电磁感应原理"))) return "not created: top";
            await harness.scrollToText("填充段落 20");
            if (!(await harness.highlight("填充段落 20"))) return "not created: middle";
            await harness.scrollTo(10_000);
            await harness.settled();
            if (!(await harness.highlight("这是全文最后一段"))) return "not created: bottom";
            if (harness.annotations().length !== 3) return `annotation count ${harness.annotations().length}`;
            for (const ann of harness.annotations()) {
                if (!stores.get(NOTE)!.isLocated(ann.id)) return `unlocated: ${ann.id}`;
            }
            await harness.scrollTo(0);
            const top = harness.painted().find((painted) => painted.id === idBy("highlight", 0));
            if (!top) return "first annotation not painted";
            const want = contentRectOf("变压器是利用电磁感应原理")!;
            const mark = top.marks.find((item) => item.cls.includes("zr-hl"))!;
            if (!near(mark.left, want.x) || !near(mark.top + mark.height, want.y + want.h, 3)) {
                return `mark ${JSON.stringify(mark)} vs text ${JSON.stringify(want)}`;
            }
            return null;
        },
    },
    {
        name: "滚动到远处再回来：批注重绘，数量不变，没有重复",
        async run() {
            await harness.scrollTo(10_000);
            await harness.scrollTo(0);
            const painted = harness.painted();
            const ids = painted.map((item) => item.id);
            if (new Set(ids).size !== ids.length) return "duplicate groups";
            if (!ids.includes(idBy("highlight", 0))) return "first annotation missing after scroll";
            return null;
        },
    },
    {
        name: "滚动到远处：目标节重新挂载后其批注被绘制",
        async run() {
            await harness.scrollTo(10_000);
            const ids = harness.painted().map((item) => item.id);
            if (!ids.includes(idBy("highlight", 2))) return "last annotation not painted at the bottom";
            return null;
        },
    },
    {
        name: "侧栏点击：跳转到顶部的批注并居中，卡片高亮",
        async run() {
            const id = idBy("highlight", 0);
            await harness.toggleSidebar(true);
            const card = harness
                .sidebarCards()
                .find((item) => item.id === id);
            if (!card) return "card missing";
            harness.clickSelector(`.zr-annotation[data-id="${id}"]`);
            await wait(900);
            await settle();
            const group = document.querySelector<HTMLElement>(`.zr-group[data-id="${id}"]`);
            if (!group) return "group missing";
            const mark = group.querySelector<HTMLElement>(".zr-hl")!;
            const preview = panes[0]!.previewEl;
            const origin = preview.getBoundingClientRect();
            const markTop = origin.top + parseFloat(mark.style.top) - preview.scrollTop;
            const middle = markTop - (origin.top + preview.clientHeight / 2);
            // At the start of the note the page cannot scroll further up:
            // being on screen is the best an annotation there can do.
            const onScreen = markTop >= origin.top && markTop <= origin.top + preview.clientHeight;
            if (!(onScreen && (preview.scrollTop < 1 || Math.abs(middle) <= 80))) {
                return `not centered: ${Math.round(middle)}px off`;
            }
            if (!harness.sidebarCards().find((card) => card.id === id)?.selected) {
                return "sidebar card not selected";
            }
            // The scenarios that follow look at popups: sidebar closed.
            await harness.toggleSidebar(false);
            return null;
        },
    },
    {
        name: "评论与标签：未选中不显示，单选即出现（评论直接是编辑框），有值后保留；多选不展开",
        async run() {
            const first = idBy("highlight", 0);
            const middle = idBy("highlight", 1);
            await harness.toggleSidebar(true);
            const row = (id: string, selector: string): Element | null =>
                document.querySelector(`.zr-annotation[data-id="${id}"] ${selector}`);
            const card = (id: string): Element | null =>
                document.querySelector(`.zr-annotation[data-id="${id}"]`);
            // The previous scenario left the first card selected: move the
            // selection to the middle one and check the state machine.
            harness.clickSelector(`.zr-annotation[data-id="${middle}"]`);
            await settle();
            if (row(first, ".zr-comment") || row(first, ".zr-tags")) {
                return "rows shown on an unselected card without comment or tags";
            }
            // Engine: the comment of the one selected card is an editor at once.
            const textarea = row(middle, ".zr-comment textarea") as HTMLTextAreaElement | null;
            if (!textarea) return "selected card misses its comment editor";
            if (!row(middle, ".zr-tags")) return "selected card misses its tags row";
            // A comment typed into the card editor is saved when it is left.
            textarea.focus();
            textarea.value = "回归侧栏评论";
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
            textarea.dispatchEvent(new FocusEvent("blur"));
            await settle();
            if (harness.annotations().find((ann) => ann.id === middle)?.comment !== "回归侧栏评论") {
                return "typed comment not saved";
            }
            // A tag added on the selected card.
            harness.clickSelector(`.zr-annotation[data-id="${middle}"] .zr-tags`);
            const input = row(middle, ".zr-tags input") as HTMLInputElement | null;
            if (!input) return "tag editor not opened";
            input.value = "回归标签";
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            await settle();
            const tagged = [...row(middle, ".zr-tags")!.querySelectorAll(".zr-tag")].some(
                (chip) => chip.textContent === "回归标签",
            );
            if (!tagged) return "tag not added";
            // Selecting the first card again: the middle card keeps its
            // filled rows, the selected first one gains its own.
            harness.clickSelector(`.zr-annotation[data-id="${first}"]`);
            await settle();
            if (row(middle, ".zr-comment")?.textContent !== "回归侧栏评论") {
                return "comment lost on deselect";
            }
            if (![...row(middle, ".zr-tags")!.querySelectorAll(".zr-tag")].some((chip) => chip.textContent === "回归标签")) {
                return "tags lost on deselect";
            }
            if (!row(first, ".zr-comment textarea") || !row(first, ".zr-tags")) {
                return "selected card did not gain its rows";
            }
            // Engine: a comment on an unselected card selects the annotation.
            harness.clickSelector(`.zr-annotation[data-id="${middle}"] .zr-comment`);
            await settle();
            if (!card(middle)?.classList.contains("is-selected") || !row(middle, ".zr-comment textarea")) {
                return "clicking a card's comment did not select it";
            }
            // Engine: several selected annotations are only highlighted —
            // no editor is expanded for any of them.
            harness.clickSelector(`.zr-annotation[data-id="${first}"]`, { ctrlKey: true });
            await settle();
            if (!card(first)?.classList.contains("is-selected")) return "ctrl-click not multi-selected";
            if (document.querySelector(".zr-sidebar .zr-annotation textarea")) {
                return "editor expanded for a multi-selection";
            }
            if (row(first, ".zr-tags")) return "tags row shown for a multi-selected card without tags";
            // Leave no trace for the scenarios that follow.
            document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
            stores.get(NOTE)!.update(middle, { comment: "", tags: [] });
            await harness.toggleSidebar(false);
            return null;
        },
    },
    {
        name: "上方插入 12 行：未重渲染的节行号更新，行号提示保持精确",
        async run() {
            // Line hints name the section a fragment lives in; everything
            // moves down by exactly what is inserted above it.
            const before = harness.annotations().map((ann) => ann.id);
            const beforeLines = new Map(harness.annotations().map((ann) => [ann.id, firstLine(ann.id)]));
            const lines = sampleNote().split("\n");
            const inserted = 13;
            lines.splice(1, 0, ...Array.from({ length: inserted - 1 }, (_, k) => `插入的行 ${k + 1}`), "");
            const text = lines.join("\n");
            await harness.setText(text);
            const anns = harness.annotations();
            for (const ann of anns) {
                const expected = beforeLines.get(ann.id)! + inserted;
                const actual = firstLine(ann.id);
                if (actual !== expected) return `${ann.type} ${ann.id}: line ${actual}, expected ${expected}`;
                if (!stores.get(NOTE)!.isLocated(ann.id)) return `unlocated ${ann.id}`;
            }
            // Restore the note for the following scenarios.
            await harness.setText(sampleNote());
            if (harness.annotations().map((ann) => firstLine(ann.id)).join() !== [...before].map((id) => beforeLines.get(id)).join()) {
                return "lines not restored";
            }
            return null;
        },
    },
    {
        name: "修改被高亮的句子（改字）：仍锚定，引文随之更新",
        async run() {
            const note = sampleNote().replace("变压器负载运行时，二次侧电流随负载变化", "变压器带负载运行时，二次侧电流随负荷变化");
            await harness.scrollToText("变压器负载运行时");
            const id = await harness.highlight("变压器负载运行时，二次侧电流随负载变化", "#2ea8e5", "underline");
            if (!id) return "not created";
            await harness.setText(note);
            const ann = harness.annotations().find((item) => item.id === id)!;
            if (!stores.get(NOTE)!.isLocated(id)) return "unlocated after the edit";
            if (ann.text !== "变压器带负载运行时，二次侧电流随负荷变化") return `text not refreshed: ${ann.text}`;
            await harness.setText(sampleNote());
            return null;
        },
    },
    {
        name: "段落改字的同时上方插行：换了元素、挪了位置，提示跟上，之后改字仍能修复",
        async run() {
            const quote = "外特性曲线描述了二次电压随负载电流变化的关系";
            await harness.scrollToText("外特性曲线");
            const id = await harness.highlight(quote);
            if (!id) return "not created";
            const lines = sampleNote().split("\n");
            const at = lines.findIndex((line) => line.startsWith(quote));
            // The paragraph gets a new element, at a line further down.
            lines.splice(1, 0, "插入的行", "");
            lines[at + 2] = `${quote}（已校订），电压变化率是重要的性能指标。`;
            const moved = lines.join("\n");
            await harness.setText(moved);
            const store = stores.get(NOTE)!;
            if (!store.isLocated(id)) return "unlocated after the move";
            if (firstLine(id) !== at + 2) return `hint line ${firstLine(id)}, paragraph at ${at + 2}`;
            // The quoted words change too: repaired, the hint is right again.
            await harness.setText(moved.replace("随负载电流变化的关系", "随负载电流变动的关系"));
            if (!store.isLocated(id)) return "not repaired after the edit";
            if (store.get(id)!.text !== "外特性曲线描述了二次电压随负载电流变动的关系") {
                return `text not refreshed: ${store.get(id)!.text}`;
            }
            await harness.setText(sampleNote());
            if (!store.isLocated(id)) return "unlocated after restore";
            return null;
        },
    },
    {
        name: "强制重渲染（同一批元素）：无重复，仍可定位",
        async run() {
            const count = harness.annotations().length;
            await harness.rerender();
            await harness.scrollTo(10_000);
            await harness.scrollTo(0);
            for (const ann of harness.annotations()) {
                if (!stores.get(NOTE)!.isLocated(ann.id)) return `unlocated: ${ann.id}`;
            }
            const ids = harness.painted().map((item) => item.id);
            if (new Set(ids).size !== ids.length) return "duplicate groups";
            if (harness.annotations().length !== count) return "annotation count changed";
            return null;
        },
    },
    {
        name: "删除被高亮的句子：标记为未定位，页面上不留残影",
        async run() {
            await harness.scrollToText("效率特性表明");
            const id = await harness.highlight("效率特性表明，当可变损耗等于不变损耗时变压器效率最高。");
            if (!id) return "not created";
            await harness.setText(sampleNote().replace("效率特性表明，当可变损耗等于不变损耗时变压器效率最高。", "（本句已删除）"));
            if (stores.get(NOTE)!.isLocated(id)) return "still located";
            if (harness.painted().some((item) => item.id === id)) return "still painted";
            // The store coalesces the re-render's notifications.
            await wait(200);
            await harness.toggleSidebar(true);
            if (!harness.sidebarCards().find((card) => card.id === id)?.unlocated) {
                return "sidebar card not dimmed";
            }
            await harness.setText(sampleNote());
            await harness.toggleSidebar(false);
            if (!stores.get(NOTE)!.isLocated(id)) return "not re-located after undo";
            return null;
        },
    },
    {
        name: "旧版锚点（DOM 选择器）直接丢弃并从文件删除；共用文件的 PDF 批注原样保留",
        async run() {
            await reloadStore();
            harness.injectLegacy("外特性曲线描述了二次电压随负载电流变化的关系", "highlight");
            await harness.open();
            const store = stores.get(NOTE)!;
            const savedIds = (): string[] => (sidecar.get(NOTE) ?? []).map((ann) => ann.id);
            if (store.get("LEGACY01")) return "legacy annotation loaded";
            if (store.get("PDF00001")) return "PDF annotation taken for a note annotation";
            if (harness.annotations().some((ann) => ann.id === "PDF00001")) {
                return "PDF annotation listed in the sidebar";
            }
            // Dropped from the file when it was opened, not at the first edit.
            if (savedIds().includes("LEGACY01")) return "legacy annotation still in the file";
            const pdf = (sidecar.get(NOTE) ?? []).find((ann) => ann.id === "PDF00001");
            const pageIndex = (pdf?.position as { pageIndex?: number } | undefined)?.pageIndex;
            if (pageIndex !== 2) return `PDF annotation lost (pageIndex ${pageIndex})`;
            // … and it outlives the next save of this note's own annotations.
            await harness.highlight("这是全文最后一段");
            await store.flush();
            if (savedIds().includes("LEGACY01")) return "legacy annotation back in the file";
            if (!savedIds().includes("PDF00001")) return "PDF annotation lost on save";
            return null;
        },
    },
    {
        name: "重复文字：被批注的词在前文也出现，重新打开后只画在被批注的那一处",
        async run() {
            const sentence = "效率特性表明，当可变损耗等于不变损耗时变压器效率最高。";
            await harness.scrollToText("效率特性表明");
            // "变压器" occurs in six passages above this one; they render first.
            const id = await harness.highlightWithin(sentence, "变压器");
            if (!id) return "not created";
            const painted = (): Painted[] => harness.painted().filter((item) => item.id === id);
            if (painted().length !== 1) return `painted ${painted().length} times before reopening`;
            await reloadStore();
            await harness.open();
            await harness.scrollToText("效率特性表明");
            const groups = painted();
            if (groups.length !== 1) return `painted ${groups.length} times after reopening`;
            if (firstLine(id) !== lineOf(sampleNote(), sentence)) return `hint moved to line ${firstLine(id)}`;
            const mark = groups[0]!.marks[0]!;
            const want = contentRectOf("变压器效率最高")!;
            if (!near(mark.left, want.x) || !near(mark.top + mark.height, want.y + want.h, 3)) {
                return `mark at ${mark.left},${mark.top}; the annotated occurrence is at ${want.x},${want.y}`;
            }
            return null;
        },
    },
    {
        name: "插件在视图渲染完之后才加载：已有的节重新登记，批注照常显示",
        async run() {
            const located = harness
                .annotations()
                .filter((ann) => stores.get(NOTE)!.isLocated(ann.id))
                .map((ann) => ann.id);
            await reloadStore();
            await harness.open(undefined, true);
            await harness.scrollTo(0);
            if (harness.attached().length === 0) return "no section registered";
            const store = stores.get(NOTE)!;
            for (const id of located) {
                if (!store.isLocated(id)) return `unlocated: ${id}`;
            }
            if (harness.painted().length === 0) return "nothing painted";
            return null;
        },
    },
    {
        name: "同一窗格切换到另一篇笔记：渲染器沿用的节（HTML 相同）按新文件登记",
        async run() {
            const shared = "两篇笔记共有的一段文字，渲染器会沿用同一个节元素。";
            const first = ["# 甲", "", shared, "", "甲独有的段落。", ""].join("\n");
            const second = ["# 乙", "", "乙独有的段落。", "", shared, "", "结尾。", ""].join("\n");
            const OTHER = "notes/乙.md";
            await harness.open(first);
            await harness.scrollTo(0);
            const inFirst = await harness.highlight(shared);
            if (!inFirst) return "not created in the first note";
            const paintedIds = (): string[] => harness.painted().map((item) => item.id);
            await harness.openFile(OTHER, second);
            if (paintedIds().includes(inFirst)) return "the first note's annotation painted in the second note";
            const inSecond = await harness.highlight(shared);
            if (!inSecond) return "not created in the second note";
            const other = stores.get(OTHER)!;
            if (!other.isLocated(inSecond)) return "unlocated in the second note";
            const line = (other.get(inSecond)!.position as { fragments: Array<{ line: number }> }).fragments[0]!.line;
            if (line !== 4) return `line ${line}, the paragraph is on 4`;
            // And back: each note shows its own annotation on the paragraph.
            await harness.openFile(NOTE, first);
            if (paintedIds().includes(inSecond)) return "the second note's annotation painted in the first note";
            if (!paintedIds().includes(inFirst)) return "the first note's annotation not painted after switching back";
            await harness.open();
            return null;
        },
    },
    {
        name: "选区弹窗：选中文字出现弹窗，点色块生成同色批注并关闭",
        async run() {
            await harness.scrollTo(0);
            const text = "油箱：容纳绝缘油，起散热作用";
            if (!harness.select(text)) return "text not found";
            await wait(400);
            const popup = harness.selectionPopup();
            if (!popup) return "selection popup not shown";
            const rect = harness.textRect(text)!;
            const below = popup.top >= rect.bottom - 1;
            const above = popup.top + popup.height <= rect.top + 1;
            if (!(below || above)) return `popup overlaps the selection: ${JSON.stringify(popup)}`;
            if (!popup.arrow) return "no arrow side class";
            const swatch = [...document.querySelectorAll<HTMLElement>(".zr-selection-popup .zr-color-button")]
                .find((button) => button.title === "绿色")!;
            swatch.click();
            await settle();
            if (harness.selectionPopup()) return "popup still open";
            const ann = harness.annotations().find((item) => item.text === text);
            if (!ann) return "annotation not created";
            if (ann.color !== "#5fb236") return `color ${ann.color}`;
            if (harness.annotations().filter((item) => item.text === text).length !== 1) return "duplicates";
            return null;
        },
    },
    {
        name: "点击高亮：选中框 + 批注弹窗；评论即时保存；Esc 关闭",
        async run() {
            const text = "变压器是利用电磁感应原理";
            await harness.clickText(text);
            const popup = harness.popup();
            if (!popup) return "popup not shown";
            const group = document.querySelector<HTMLElement>(`.zr-group[data-id="${idBy("highlight", 0)}"]`)!;
            if (!group.querySelector(".zr-outline")) return "no selection outline";
            if (!group.classList.contains("is-selected")) return "group not selected";
            const textarea = document.querySelector<HTMLTextAreaElement>(".zr-annotation-popup textarea")!;
            textarea.value = "核心定义，必考";
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
            await wait(700);
            const ann = harness.annotations().find((item) => item.id === idBy("highlight", 0))!;
            if (ann.comment !== "核心定义，必考") return `comment "${ann.comment}"`;
            // The comment indicator appears on the page (after the repaint).
            await settle();
            if (!document.querySelector(".zr-group .zr-cicon")) return "no comment indicator";
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await frames();
            if (harness.popup()) return "popup not closed by Escape";
            if (document.querySelector(".zr-group.is-selected")) return "still selected";
            return null;
        },
    },
    {
        name: "悬停高亮：显示悬停底色，移开后消失",
        async run() {
            const text = "变压器是利用电磁感应原理";
            await harness.hoverText(text);
            const hover = document.querySelector(".zr-group.is-hover");
            if (!hover) return "no hover state";
            if (getComputedStyle(hover.querySelector(".zr-hover-rect")!).display === "none") {
                return "hover rect hidden";
            }
            panes[0]!.previewEl.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
            await frames();
            if (document.querySelector(".zr-group.is-hover")) return "hover stuck";
            return null;
        },
    },
    {
        name: "便签工具：图标落在点击处；拖到另一段落后改锚到那个块",
        async run() {
            await harness.scrollToText("填充段落 6");
            const text = "填充段落 6";
            const note = await harness.noteAtText(text);
            if (!note) return "note not created";
            // The neighbouring paragraphs differ by one digit: the note
            // must not take any of them for its own.
            const state = harness.debug(note) as { blockHosts: Array<{ line: number }>; annotation: { line: number } };
            if (state.blockHosts.length !== 1) return `note resolved in ${state.blockHosts.length} sections`;
            if (state.annotation.line !== lineOf(sampleNote(), "填充段落 6：")) return `line ${state.annotation.line}`;
            const mark = harness.painted().find((item) => item.id === note)?.marks[0];
            if (!mark || !mark.cls.includes("zr-note")) return "note not painted";
            const want = contentRectOf(text)!;
            if (!near(mark.left, want.x + want.w / 2 - 12) || !near(mark.top, want.y + want.h / 2 - 12)) {
                return `note at ${mark.left},${mark.top}; text center ${want.x + want.w / 2},${want.y + want.h / 2}`;
            }
            const before = harness.annotations().find((item) => item.id === note)!;
            const target = contentRectOf("填充段落 7")!;
            await harness.dragNote(note, 0, target.y - want.y);
            const after = harness.annotations().find((item) => item.id === note)!;
            if (after.position === before.position) return "anchor unchanged";
            if (!stores.get(NOTE)!.isLocated(note)) return "unlocated after drag";
            const moved = harness.debug(note) as {
                blockHosts: Array<{ line: number }>;
                annotation: { line: number };
            };
            if (moved.blockHosts.length !== 1) return `dragged note resolved in ${moved.blockHosts.length} sections`;
            if (moved.annotation.line !== lineOf(sampleNote(), "填充段落 7：")) {
                return `dragged note on line ${moved.annotation.line}`;
            }
            if (harness.painted().filter((item) => item.id === note).length !== 1) return "duplicated";
            return null;
        },
    },
    {
        name: "区域工具：拖拽生成区域框，位置等于拖出的矩形",
        async run() {
            await harness.scrollToText("填充段落 9");
            // The drag happens in client coordinates.
            const text = harness.textRect("填充段落 9")!;
            const x = text.left;
            const y = text.top - 4;
            const id = await harness.area(x, y, 220, 64);
            if (!id) return "area not created";
            const mark = harness.painted().find((item) => item.id === id)?.marks[0];
            if (!mark || !mark.cls.includes("zr-area")) return "area not painted";
            const preview = panes[0]!.previewEl;
            const origin = preview.getBoundingClientRect();
            const want = {
                x: x - origin.left + preview.scrollLeft,
                y: y - origin.top + preview.scrollTop,
            };
            if (!near(mark.left, want.x, 1) || !near(mark.top, want.y, 1) || !near(mark.width, 220, 1)) {
                return `area at ${JSON.stringify(mark)}, wanted ${want.x},${want.y},220x64`;
            }
            return null;
        },
    },
    {
        name: "便签与区域：上方插行后跟着所在段落移动，仍可定位",
        async run() {
            const note = idBy("note");
            const area = idBy("image");
            // Where the mark sits inside its paragraph (content coordinates).
            const offsetInBlock = (id: string, block: string): number | null => {
                const mark = harness.painted().find((item) => item.id === id)?.marks[0];
                return mark ? mark.top - contentRectOf(block)!.y : null;
            };
            await harness.scrollToText("填充段落 7");
            const noteOffset = offsetInBlock(note, "填充段落 7");
            await harness.scrollToText("填充段落 9");
            const areaOffset = offsetInBlock(area, "填充段落 9");
            if (noteOffset === null || areaOffset === null) return "note or area not painted";
            const noteLine = firstLine(note);
            const areaLine = firstLine(area);
            const lines = sampleNote().split("\n");
            const inserted = 13;
            lines.splice(1, 0, ...Array.from({ length: inserted - 1 }, (_, k) => `插入的行 ${k + 1}`), "");
            await harness.setText(lines.join("\n"));
            const store = stores.get(NOTE)!;
            if (!store.isLocated(note) || !store.isLocated(area)) return "unlocated after the shift";
            if (firstLine(note) !== noteLine + inserted) return `note line ${firstLine(note)}`;
            if (firstLine(area) !== areaLine + inserted) return `area line ${firstLine(area)}`;
            await harness.scrollToText("填充段落 7");
            if (!near(offsetInBlock(note, "填充段落 7")!, noteOffset, 2)) return "note left its paragraph";
            await harness.scrollToText("填充段落 9");
            if (!near(offsetInBlock(area, "填充段落 9")!, areaOffset, 2)) return "area left its paragraph";
            await harness.setText(sampleNote());
            if (firstLine(note) !== noteLine || firstLine(area) !== areaLine) return "lines not restored";
            return null;
        },
    },
    {
        name: "一字不差的段落：便签不会被前文里相同的那段抢走",
        async run() {
            const dup = "重复的段落：这一段在笔记里出现了两次，用来验证便签始终贴在它所在的那一段上。";
            const text = ["# 重复段落", "", dup, "", "中间的段落，内容不同。", "", dup, "", "结尾的段落。", ""].join("\n");
            await harness.setText(text);
            await harness.scrollTo(0);
            const note = await harness.noteAtText(dup, 1);
            if (!note) return "note not created";
            // Where the icon sits inside the second copy (content coordinates).
            const offsetInBlock = (): number | null => {
                const marks = harness.painted().find((item) => item.id === note)?.marks ?? [];
                return marks.length === 1 ? marks[0]!.top - contentRectOf(dup, 1)!.y : null;
            };
            const before = offsetInBlock();
            if (before === null) return "note not painted exactly once";
            // Reopen: the first copy renders before the noted one.
            await reloadStore();
            await harness.open(text);
            await harness.scrollTo(0);
            const after = offsetInBlock();
            if (after === null) return "note not painted exactly once after reopening";
            if (!near(after, before, 2)) return `note moved ${Math.round(after - before)}px`;
            if (firstLine(note) !== 6) return `hint line ${firstLine(note)}`;
            // Back to the sample note for the following scenarios.
            await harness.open();
            return null;
        },
    },
    {
        name: "工具栏与便签上的点击不会冒泡到阅读视图（不会触发双击切模式）",
        async run() {
            leakedPresses = 0;
            harness.clickSelector(".zr-toolbar .zr-tool-underline");
            harness.clickSelector(".zr-toolbar .zr-tool-shown");
            harness.clickSelector(".zr-toolbar .zr-tool-shown");
            harness.clickSelector(".zr-toolbar .zr-toolbar-dropdown-button");
            document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
            const note = document.querySelector<HTMLElement>(".zr-note");
            if (note) {
                const { x, y } = center(note.getBoundingClientRect());
                for (let k = 0; k < 2; k++) {
                    pointer(note, "pointerdown", x, y);
                    pointer(document, "pointerup", x, y);
                    note.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
                }
            }
            await frames();
            if (leakedPresses !== 0) return `${leakedPresses} presses reached the reading view`;
            if (panes[0]!.mode !== "preview") return "view left reading mode";
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            return null;
        },
    },
    {
        name: "工具栏：高亮/下划线工具切换，「隐藏批注」收起覆盖层",
        async run() {
            harness.clickSelector(".zr-toolbar .zr-tool-highlight");
            if (harness.toolbarState().tool !== "zr-tool-highlight") return `tool ${harness.toolbarState().tool}`;
            harness.clickSelector(".zr-toolbar .zr-tool-underline");
            if (harness.toolbarState().tool !== "zr-tool-underline") return `tool ${harness.toolbarState().tool}`;
            harness.clickSelector(".zr-toolbar .zr-tool-underline");
            if (harness.toolbarState().tool !== "") return "tool not disarmed";
            harness.clickSelector(".zr-toolbar .zr-tool-shown");
            if (harness.toolbarState().shown) return "still shown";
            if (getComputedStyle(document.querySelector<HTMLElement>(".zr-layer")!).display !== "none") {
                return "layer visible";
            }
            harness.clickSelector(".zr-toolbar .zr-tool-shown");
            if (!harness.toolbarState().shown) return "not shown again";
            return null;
        },
    },
    {
        name: "两个窗格打开同一文件：各画各的，上方插行后行号只平移一次",
        async run() {
            await harness.openSecondPane();
            const second = panes[1]!;
            const count = second.previewEl.querySelectorAll(".zr-group").length;
            // Its window shows the top of the note: two annotations there.
            if (count < 2) return `second pane painted ${count}`;
            // Two panes both see the edit; the stored line must still move once.
            const store = stores.get(NOTE)!;
            const shown = harness.annotations().filter((ann) => store.isLocated(ann.id));
            const beforeLines = new Map(shown.map((ann) => [ann.id, firstLine(ann.id)]));
            const lines = sampleNote().split("\n");
            const inserted = 31;
            lines.splice(1, 0, ...Array.from({ length: inserted - 1 }, (_, k) => `插入 ${k}`), "");
            await harness.setText(lines.join("\n"));
            for (const ann of shown) {
                if (!store.isLocated(ann.id)) return `unlocated ${ann.id}`;
                const expected = beforeLines.get(ann.id)! + inserted;
                if (firstLine(ann.id) !== expected) {
                    return `${ann.id}: line ${firstLine(ann.id)}, expected ${expected}`;
                }
            }
            await harness.setText(sampleNote());
            for (const ann of shown) {
                if (firstLine(ann.id) !== beforeLines.get(ann.id)!) return `${ann.id}: line not restored`;
            }
            harness.closeSecondPane();
            return null;
        },
    },
    {
        name: "切换到源码模式再回来：批注仍在",
        async run() {
            // Hidden, the scroller loses its position: compare at the top.
            await harness.scrollTo(0);
            await harness.settled();
            const before = harness.painted().map((item) => item.id);
            await harness.setSourceMode(true);
            if (panes[0]!.readingView.style.display !== "none") return "reading view still visible";
            await harness.setSourceMode(false);
            await harness.scrollTo(0);
            await harness.settled();
            const after = harness.painted().map((item) => item.id);
            // The render window is a neighbourhood of the viewport: it may
            // hold one section more after the round trip, never fewer.
            const lost = before.filter((id) => !after.includes(id));
            if (lost.length > 0) return `unpainted after the round trip: ${lost.join(",")}`;
            if (new Set(after).size !== after.length) return "duplicate groups";
            return null;
        },
    },
    {
        name: "版面变窄：高亮跟着文字重新排版",
        async run() {
            await harness.scrollTo(0);
            await harness.setWidth(430);
            const want = contentRectOf("变压器是利用电磁感应原理")!;
            const mark = harness
                .painted()
                .find((item) => item.id === idBy("highlight", 0))!
                .marks.find((item) => item.cls.includes("zr-hl"))!;
            if (!near(mark.left, want.x) || !near(mark.top + mark.height, want.y + want.h, 3)) {
                return `mark ${JSON.stringify(mark)} vs text ${JSON.stringify(want)}`;
            }
            await harness.setWidth(760);
            return null;
        },
    },
    {
        name: "批注侧栏：打开后列在阅读视图左侧、工具栏之下，正文右移；卡片按文档顺序，位置标签为所在章节标题",
        async run() {
            await harness.scrollTo(0);
            const before = harness.sidebarLayout()!;
            await harness.toggleSidebar(true);
            const layout = harness.sidebarLayout()!;
            if (!layout.open || layout.narrow) return `not open beside the text: ${JSON.stringify(layout)}`;
            if (layout.sidebarLeft !== 0 || layout.sidebarWidth !== 240) {
                return `sidebar at ${layout.sidebarLeft}, ${layout.sidebarWidth}px wide`;
            }
            if (Math.abs(layout.previewLeft - layout.sidebarWidth) > 1) {
                return `text starts at ${layout.previewLeft}, sidebar is ${layout.sidebarWidth}`;
            }
            if (Math.abs(layout.previewWidth - (before.previewWidth - layout.sidebarWidth)) > 1) {
                return `text ${layout.previewWidth}px wide, was ${before.previewWidth}`;
            }
            const toolbar = document.querySelector<HTMLElement>(".zr-toolbar")!.getBoundingClientRect();
            const sidebar = document.querySelector<HTMLElement>(".zr-sidebar")!.getBoundingClientRect();
            if (Math.abs(sidebar.top - toolbar.bottom) > 1) {
                return `sidebar top ${sidebar.top}, toolbar bottom ${toolbar.bottom}`;
            }
            const cards = harness.sidebarCards();
            if (cards.length !== harness.annotations().length) return "card count";
            const ids = harness.annotations().map((ann) => ann.id);
            if (cards.map((card) => card.id).join() !== ids.join()) return "card order differs from document order";
            const first = cards.find((card) => card.id === idBy("highlight", 0))!;
            if (first.label !== "电机学笔记") return `label "${first.label}"`;
            const last = harness.annotations().find((ann) => ann.text === "这是全文最后一段")!;
            if (cards.find((card) => card.id === last.id)?.label !== "总结") return "heading label of the last";
            await harness.toggleSidebar(false);
            const closed = harness.sidebarLayout()!;
            if (closed.open || closed.previewWidth !== before.previewWidth) {
                return `not closed: ${JSON.stringify(closed)}`;
            }
            return null;
        },
    },
    {
        name: "侧栏开着时点文中批注：只选中侧栏卡片，不弹小窗；点空白处取消；关掉侧栏后点批注才弹小窗",
        async run() {
            await harness.scrollTo(0);
            await harness.toggleSidebar(true);
            // A pointer press, and no note/area gesture from a scenario just
            // before (those suppress the click that follows them for 400ms).
            harness.setTool("pointer");
            await wait(450);
            await harness.clickText("变压器是利用电磁感应原理");
            await settle();
            if (harness.popup()) return "popup opened although the sidebar is open";
            // Whatever annotation the press landed on, its card is the one.
            const selected = harness.painted().find((item) => item.selected)?.id;
            if (!selected) {
                const target = harness.annotations().find((ann) => ann.text.includes("变压器是利用电磁感应原理"));
                const sel = window.getSelection();
                const textRect = harness.textRect("变压器是利用电磁感应原理");
                const point = textRect && {
                    x: Math.round(textRect.left + Math.min(textRect.width / 3, 12)),
                    y: Math.round(textRect.top + textRect.height / 2),
                };
                const preview = panes[0]!.previewEl;
                const pr = preview.getBoundingClientRect();
                const mark = harness
                    .painted()
                    .find((item) => item.id === target?.id)
                    ?.marks.find((m) => m.cls.includes("zr-hl"));
                const markRect = mark && {
                    x: Math.round(pr.left + mark.left - preview.scrollLeft),
                    y: Math.round(pr.top + mark.top - preview.scrollTop),
                    w: Math.round(mark.width),
                    h: Math.round(mark.height),
                };
                const atPoint = point
                    ? document.elementFromPoint(point.x, point.y)
                    : null;
                const stack = point
                    ? document
                          .elementsFromPoint(point.x, point.y)
                          .map((el) => el.tagName + "." + String(el.className).slice(0, 30))
                          .slice(0, 6)
                    : [];
                const popups = document.querySelectorAll(".zr-view-popup").length;
                const c = panes[0]!.controller as unknown as {
                    suppressClickUntil: number;
                    tool: string;
                    hitTest(x: number, y: number): string | null;
                    geoms: Map<string, { type: string; rects: unknown[] }>;
                };
                const probe = point
                    ? {
                          suppressedFor: Math.round(c.suppressClickUntil - performance.now()),
                          tool: c.tool,
                          hit: c.hitTest(point.x, point.y),
                          geoms: c.geoms.size,
                      }
                    : null;
                return [
                    `no annotation selected (point ${JSON.stringify(point)}, mark ${JSON.stringify(markRect)}, target ${target?.id})`,
                    `at point ${atPoint ? atPoint.tagName + "." + atPoint.className : "none"}, popups ${popups}`,
                    `stack ${stack.join(" < ")}`,
                    `probe ${JSON.stringify(probe)}`,
                    `pressed ${lastPressTarget ? lastPressTarget.tagName + "." + String(lastPressTarget.className).slice(0, 40) : "none"}`,
                    `painted ${harness.painted().map((p) => `${p.id}:${p.type}:${p.marks.length}`).join(",")}`,
                ].join("; ");
            }
            if (!harness.sidebarCards().find((card) => card.id === selected)?.selected) {
                return "sidebar card not selected";
            }
            await harness.clickText("填充段落 1");
            if (harness.sidebarCards().some((card) => card.selected)) return "selection not dropped";
            await harness.toggleSidebar(false);
            await harness.clickText("变压器是利用电磁感应原理");
            const popup = harness.popup();
            if (!popup) return "no popup with the sidebar closed";
            if (popup.label !== "电机学笔记") return `popup label "${popup.label}"`;
            return null;
        },
    },
    {
        name: "拖拽侧栏边缘：宽度跟着指针变化（最小 180），重新打开视图仍然生效",
        async run() {
            await harness.scrollTo(0);
            await harness.toggleSidebar(true);
            await harness.resizeSidebar(320);
            let layout = harness.sidebarLayout()!;
            if (layout.sidebarWidth !== 320 || Math.abs(layout.previewLeft - 320) > 1) {
                return `after drag: ${JSON.stringify(layout)}`;
            }
            if (localStorage.getItem("zr-sidebar-width") !== "320") return "width not remembered";
            await harness.resizeSidebar(60);
            layout = harness.sidebarLayout()!;
            if (layout.sidebarWidth !== 180) return `below the minimum: ${layout.sidebarWidth}`;
            // The text follows the new width: its highlights are still on it.
            const want = contentRectOf("变压器是利用电磁感应原理")!;
            const mark = harness
                .painted()
                .find((item) => item.id === idBy("highlight", 0))!
                .marks.find((item) => item.cls.includes("zr-hl"))!;
            if (!near(mark.left, want.x) || !near(mark.top + mark.height, want.y + want.h, 3)) {
                return `mark ${JSON.stringify(mark)} vs text ${JSON.stringify(want)}`;
            }
            await harness.resizeSidebar(240);
            await harness.toggleSidebar(false);
            return null;
        },
    },
    {
        name: "窄窗格：侧栏浮在正文上方而不挤压正文，点遮罩关闭",
        async run() {
            await harness.scrollTo(0);
            await harness.setWidth(500);
            await harness.toggleSidebar(true);
            const layout = harness.sidebarLayout()!;
            if (!layout.narrow || !layout.open) return `not overlaying: ${JSON.stringify(layout)}`;
            if (layout.previewLeft !== 0 || layout.previewWidth !== layout.hostWidth) {
                return `text squeezed: ${JSON.stringify(layout)}`;
            }
            // The sidebar covers the backdrop's left part: press beyond it.
            const backdrop = document.querySelector<HTMLElement>(".zr-sidebar-backdrop");
            if (!backdrop) return "no backdrop";
            const box = backdrop.getBoundingClientRect();
            press(box.right - 20, box.top + box.height / 2);
            await settle();
            if (harness.sidebarLayout()!.open) return "backdrop did not close the sidebar";
            await harness.setWidth(760);
            return null;
        },
    },
    {
        name: "有批注的笔记重新打开时侧栏自动打开，换成没有批注的笔记则收起",
        async run() {
            // What a user sees who never toggled the sidebar.
            localStorage.removeItem("zr-sidebar-open");
            await harness.open();
            if (!harness.sidebarLayout()!.open) return "not open for a note with annotations";
            await harness.openFile("notes/另一篇.md", sampleNote().replace("电机学笔记", "另一篇笔记"));
            if (harness.sidebarLayout()!.open) return "still open for a note without annotations";
            if (harness.sidebarCards().length !== 0) return "cards of the previous note listed";
            localStorage.removeItem("zr-sidebar-open");
            return null;
        },
    },
    {
        name: "组件开关：工具栏 / 调色板 / 弹窗 / 便签区域 / 侧栏 / 大纲 关掉后部件消失，行为随之",
        async run() {
            await harness.open();
            const host = panes[0]!.readingView;
            const allOn = {
                toolbar: true,
                sidebar: true,
                outline: true,
                palette: true,
                popup: true,
                noteArea: true,
            };
            await harness.setFeatures(allOn);
            if (!host.querySelector(".zr-toolbar")) return "toolbar missing with all features on";
            // Toolbar off: the reading view keeps only the layer (and no
            // sidebar button anywhere).
            await harness.setFeatures({ toolbar: false });
            if (host.querySelector(".zr-toolbar")) return "toolbar still there";
            if (host.querySelector(".zr-tool-sidebar")) return "sidebar button without a toolbar";
            // Palette off: a text selection shows no palette, an armed text
            // tool still annotates.
            await harness.setFeatures({ toolbar: true, palette: false });
            harness.select("变压器是利用电磁感应原理");
            await wait(300);
            if (harness.selectionPopup()) return "palette shown although disabled";
            harness.setTool("highlight");
            const before = harness.annotations().length;
            harness.select("铁芯：磁路的主体");
            await wait(300);
            harness.setTool("pointer");
            if (harness.annotations().length !== before + 1) return "text tool did not annotate";
            // Popup off: clicking an annotation selects it, no popup.
            await harness.setFeatures({ palette: true, popup: false });
            await harness.clickText("变压器是利用电磁感应原理");
            await settle();
            if (harness.popup()) return "popup shown although disabled";
            if (!harness.painted().some((item) => item.selected)) return "annotation not selected";
            // Note / area off: their buttons and tools are gone.
            await harness.setFeatures({ popup: true, noteArea: false });
            if (host.querySelector(".zr-tool-note, .zr-tool-area")) return "note/area buttons still there";
            harness.setTool("note");
            if (harness.toolbarState().tool !== "") return "note tool armed although disabled";
            // Sidebar off: no sidebar element, the toggle does nothing.
            await harness.setFeatures({ noteArea: true, sidebar: false });
            if (host.querySelector(".zr-sidebar")) return "sidebar built although disabled";
            panes[0]!.controller.toggleSidebar(true);
            await settle();
            if (host.querySelector(".zr-sidebar-open")) return "sidebar opened although disabled";
            // Outline off: the sidebar has the annotations tab only.
            await harness.setFeatures({ sidebar: true, outline: false });
            await harness.toggleSidebar(true);
            if (!host.querySelector(".zr-sidebar .zr-tab-annotations")) return "annotations tab missing";
            if (host.querySelector(".zr-sidebar .zr-tab-outline")) return "outline tab despite the switch";
            if (harness.sidebarView() !== "annotations") return "view is not annotations";
            await harness.toggleSidebar(false);
            await harness.setFeatures(allOn);
            return null;
        },
    },
    {
        name: "大纲：标题树、滚动跟随当前标题、点击跳转、筛选、折叠；双击标签全展开/全折叠",
        async run() {
            // A fresh view of the sample note (the previous scenario switched
            // it to another file); its annotations make the sidebar open.
            await harness.open();
            await harness.scrollTo(0);
            await harness.toggleSidebar(true);
            harness.clickSelector(".zr-sidebar .zr-tab-outline");
            await settle();
            if (harness.sidebarView() !== "outline") return "outline tab did not switch the pane";
            const expected = ["电机学笔记", "第一章 变压器的基本原理", "第二章 变压器的运行特性", "总结"];
            let outline = harness.outline();
            if (outline.map((item) => item.title).join("|") !== expected.join("|")) {
                return `headings: ${outline.map((item) => item.title).join("|")}`;
            }
            if (outline.map((item) => item.depth).join(",") !== "0,1,1,1") {
                return `depths: ${outline.map((item) => item.depth).join(",")}`;
            }
            if (!outline[0]!.foldable || !outline[0]!.expanded) {
                return "root branch not unfoldable or not unfolded";
            }
            if (outline.slice(1).some((item) => item.foldable)) {
                return "a leaf heading has a fold toggle";
            }
            // Reading down the note: the heading above the position is active.
            // (Far jumps go through the fake renderer's height model, which
            // is only exact near the rendered window — the real app was
            // checked separately; this checks the wiring.)
            await harness.scrollTo(0);
            const atTop = harness.outline().find((item) => item.active);
            if (atTop?.title !== "电机学笔记") return `active at the top: ${atTop?.title}`;
            // Clicking a heading activates it at once (the scroll arithmetic
            // of far jumps belongs to the fake renderer's height model; the
            // real app's jump was checked separately).
            const first = harness.outline()[1]!;
            harness.clickSelector(`.zr-outline-view .item[data-line="${first.line}"] .title`);
            if (harness.outline().find((item) => item.active)?.title !== first.title) {
                return `clicked heading not active: ${harness.outline().find((item) => item.active)?.title}`;
            }
            await settle();
            // The search box filters the tree; ancestors of a match are muted.
            await harness.scrollTo(0);
            const input = document.querySelector<HTMLInputElement>(".zr-sidebar .zr-search-box input")!;
            input.value = "总结";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await settle();
            const filtered = harness.outline();
            if (filtered.map((item) => item.title).join("|") !== "电机学笔记|总结") {
                return `filtered: ${filtered.map((item) => `${item.title}${item.unmatched ? "(muted)" : ""}`).join("|")}`;
            }
            if (!filtered[0]!.unmatched) return "ancestor of the match is not muted";
            input.value = "";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await settle();
            if (harness.outline().length !== 4) return "clearing the filter did not restore the tree";
            // The chevron folds a branch; a double click on the tab toggles all.
            harness.clickSelector('.zr-outline-view .item[data-line="0"] .toggle');
            await settle();
            if (harness.outline().length !== 1) return "fold toggle did not hide the children";
            const tab = document.querySelector<HTMLElement>(".zr-sidebar .zr-tab-outline")!;
            const doubleClick = (): void => {
                tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
            };
            doubleClick();
            await settle();
            if (harness.outline().length !== 4) return "double click did not unfold all";
            doubleClick();
            await settle();
            if (harness.outline().length !== 1) return "second double click did not fold all";
            doubleClick();
            await settle();
            if (harness.outline().length !== 4) return "third double click did not unfold all";
            // Back to the annotations pane for whatever follows.
            harness.clickSelector(".zr-sidebar .zr-tab-annotations");
            await settle();
            if (harness.sidebarView() !== "annotations") return "did not switch back";
            await harness.toggleSidebar(false);
            return null;
        },
    },
];

async function runAll(): Promise<TestResult[]> {
    // Every run starts from an empty note.
    destroyPanes();
    resetStores();
    results = [];
    await harness.open();

    for (const check of checks) {
        running = check.name;
        try {
            const detail = await check.run();
            results.push({ name: check.name, ok: !detail, detail: detail ?? undefined });
        } catch (error) {
            results.push({
                name: check.name,
                ok: false,
                detail: error instanceof Error ? `${error.message}\n${error.stack}` : String(error),
            });
        }
        console.log(`${results[results.length - 1]!.ok ? "PASS" : "FAIL"}  ${check.name}${results[results.length - 1]!.detail ? `\n      → ${results[results.length - 1]!.detail}` : ""}`);
    }
    running = null;
    return results;
}

/** The scenario running now (null when idle) and those finished so far. */
let running: string | null = null;
let results: TestResult[] = [];

/* ================================================================ */
/*  Boot                                                             */
/* ================================================================ */

declare global {
    interface Window {
        harness: Harness;
    }
}

/**
 * Frames are this page's heartbeat: the fake renderer, the controller's
 * coalescing and the waits below all run on `requestAnimationFrame`. A window
 * that is not painted — the app in the background, its browser pane
 * collapsed — withholds them, and the suite would wait forever. A message
 * channel stands in then: its ticks are not subject to the background timer
 * clamp (a `setTimeout` there is one tick per second), so one animation
 * frame is one message, whichever comes first. Layout reads still force
 * layout, so the geometry the scenarios measure stays exact.
 */
function keepFramesComing(): void {
    const raf = window.requestAnimationFrame.bind(window);
    const caf = window.cancelAnimationFrame.bind(window);
    interface PendingFrame {
        done: boolean;
        callback: FrameRequestCallback;
    }
    const pending = new Map<number, PendingFrame>();
    const channel = new MessageChannel();
    channel.port1.onmessage = (event): void => {
        const frame = pending.get(event.data as number);
        if (!frame || frame.done) return;
        frame.done = true;
        pending.delete(event.data as number);
        frame.callback(performance.now());
    };
    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
        let id = 0;
        id = raf((time) => {
            const frame = pending.get(id);
            if (!frame) return;
            frame.done = true;
            pending.delete(id);
            frame.callback(time);
        });
        pending.set(id, { done: false, callback });
        channel.port2.postMessage(id);
        return id;
    };
    window.cancelAnimationFrame = (id: number): void => {
        const frame = pending.get(id);
        if (frame) {
            frame.done = true;
            pending.delete(id);
        }
        caf(id);
    };
}

keepFramesComing();
buildShell();
window.harness = harness;
void harness.open();
