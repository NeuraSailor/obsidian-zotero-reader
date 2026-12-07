/**
 * Shared primitives for the native Markdown annotation modules: constants,
 * preferences, Zotero's icon set, the pointer-drag gesture, and logging.
 * Everything here is stateless — the annotation store and the per-view
 * controller are the stateful consumers.
 *
 * Icons are the Zotero reader's own 16×16 set (reader/src/common/icons,
 * AGPL-3.0), restated as DOM builders.
 */

import { DEFAULT_ANNOTATION_COLOR } from "./anchor";

/** Pointer travel below which a drag counts as a click. */
export const DRAG_THRESHOLD_PX = 4;

/** Smallest region box that counts as a selection (px, per side). */
export const AREA_MIN_SIZE_PX = 12;

/** Note icon size on the page, in px (engine: 24 units). */
export const NOTE_ICON_SIZE = 24;

/** Comment indicator size on the page, in px (engine: 7pt). */
export const COMMENT_ICON_SIZE = 10;

/* ---------- Preferences (per device, best-effort) ---------- */

export type AnnotationMode = "highlight" | "underline";

const MODE_PREF_KEY = "zr-annotation-mode";
const COLOR_PREF_KEY = "zr-tool-color";
const DEBUG_KEY = "zr-debug";

export function loadModePref(): AnnotationMode {
    try {
        return localStorage.getItem(MODE_PREF_KEY) === "underline"
            ? "underline"
            : "highlight";
    } catch {
        return "highlight";
    }
}

export function saveModePref(mode: AnnotationMode): void {
    try {
        localStorage.setItem(MODE_PREF_KEY, mode);
    } catch {
        // Preference is best-effort
    }
}

export function loadColorPref(): string {
    try {
        return localStorage.getItem(COLOR_PREF_KEY) || DEFAULT_ANNOTATION_COLOR;
    } catch {
        return DEFAULT_ANNOTATION_COLOR;
    }
}

export function saveColorPref(color: string): void {
    try {
        localStorage.setItem(COLOR_PREF_KEY, color);
    } catch {
        // Preference is best-effort
    }
}

const SIDEBAR_OPEN_KEY = "zr-sidebar-open";
const SIDEBAR_WIDTH_KEY = "zr-sidebar-width";

/** Engine default sidebar width, and the least it can be dragged to. */
export const SIDEBAR_DEFAULT_WIDTH = 240;
export const SIDEBAR_MIN_WIDTH = 180;

function readPref(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function writePref(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Preference is best-effort
    }
}

/**
 * The sidebar state the reader chose, shared by every reading view (engine:
 * one reader state). Null until then: a note that has annotations starts
 * with the sidebar open, one without starts without.
 */
export function loadSidebarOpenPref(): boolean | null {
    const value = readPref(SIDEBAR_OPEN_KEY);
    return value === "1" ? true : value === "0" ? false : null;
}

export function saveSidebarOpenPref(open: boolean): void {
    writePref(SIDEBAR_OPEN_KEY, open ? "1" : "0");
}

export function loadSidebarWidthPref(): number {
    const width = Number(readPref(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(width) && width >= SIDEBAR_MIN_WIDTH
        ? Math.round(width)
        : SIDEBAR_DEFAULT_WIDTH;
}

export function saveSidebarWidthPref(width: number): void {
    writePref(SIDEBAR_WIDTH_KEY, String(Math.round(width)));
}

/* ---------- Diagnostics ---------- */

function debugEnabled(): boolean {
    try {
        return localStorage.getItem(DEBUG_KEY) === "1";
    } catch {
        return false;
    }
}

/** Verbose trace — off unless `localStorage.zr-debug = "1"`. */
export function zrDebug(...args: unknown[]): void {
    if (!debugEnabled()) return;
    // eslint-disable-next-line no-console
    console.log("[ZR]", ...args);
}

export function zrWarn(...args: unknown[]): void {
    // eslint-disable-next-line no-console
    console.warn("[ZR]", ...args);
}

/* ---------- DOM / SVG builders ---------- */

/**
 * Pure-DOM builders. The floating UI may live in a popout window, whose
 * elements don't carry Obsidian's `createEl` prototype helpers.
 */
export function mkEl(doc: Document, tag: string, cls?: string, text?: string): HTMLElement {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
}

export function mkButton(
    doc: Document,
    cls: string,
    title?: string,
): HTMLButtonElement {
    const button = mkEl(doc, "button", cls) as HTMLButtonElement;
    button.type = "button";
    button.tabIndex = -1;
    if (title) button.title = title;
    // Buttons inside the popups must not steal focus or clear the text
    // selection that created them. (The tags row is a button that hosts an
    // input while it is edited — that input must take focus normally.)
    button.addEventListener("mousedown", (event) => {
        if (event.target === button) event.preventDefault();
    });
    return button;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgIcon(doc: Document, viewBox: string): SVGSVGElement {
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("xmlns", SVG_NS);
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("fill", "none");
    return svg;
}

function svgPath(doc: Document, d: string, attrs: Record<string, string>): SVGPathElement {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    for (const [key, value] of Object.entries(attrs)) {
        path.setAttribute(key, value);
    }
    return path;
}

const PATHS = {
    highlight:
        "M2 2h12v12H2zM1 1h14v14H1V2zm12 12L8.75 3h-1.5L3 13h1.63l1.275-3h4.19l1.275 3zM8 5.07 6.33 9h3.34z",
    underline:
        "M13 13 8.75 3h-1.5L3 13h1.63l1.275-3h4.19l1.275 3zM8 5.07 6.33 9h3.34zM15 15v-1H1v1z",
    area:
        "M10 1H6v1h4zm2 3H4v8h8zM3 3v10h10V3zm11 11v-2h1v3h-3v-1zm1-8h-1v4h1zM1 6h1v4H1zm5 8h4v1H6zm6-12h2v2h1V1h-3zM2 2v2H1V1h3v1zm2 12H2v-2H1v3h3z",
};

/** Annotation-type glyph (`highlight` / `underline` / `note` / `area`) in currentColor. */
export function appendTypeIcon(
    doc: Document,
    parent: HTMLElement,
    type: string,
): void {
    const svg = svgIcon(doc, "0 0 16 16");
    if (type === "note") {
        const path = doc.createElementNS(SVG_NS, "path");
        path.setAttribute(
            "d",
            "M7.5 14.5h7v-13h-13v7m6 6-6-6m6 6v-6h-6",
        );
        path.setAttribute("stroke", "currentColor");
        path.setAttribute("stroke-width", "1.25");
        svg.append(path);
    } else {
        const d =
            type === "underline"
                ? PATHS.underline
                : type === "area"
                  ? PATHS.area
                  : PATHS.highlight;
        svg.append(svgPath(doc, d, { "fill-rule": "evenodd", fill: "currentColor" }));
    }
    parent.append(svg);
}

/* The engine's 20×20 set, for the toolbar and the sidebar header. */
const GLYPHS_20: Record<string, ReadonlyArray<readonly [string, Record<string, string>]>> = {
    highlight: [
        [
            "M3 3h14v14H3zM1.75 1.75h16.5v16.5H1.75V3zM16 16 11 4H9L4 16h2.167l1.25-3h5.166l1.25 3zm-6-9.2-1.958 4.7h3.916z",
            { "fill-rule": "evenodd", fill: "currentColor" },
        ],
    ],
    underline: [
        [
            "M16 16 11 4H9L4 16h2.167l1.25-3h5.166l1.25 3zm-6-9.2-1.958 4.7h3.916zM2 17h16v1.25H2v-1z",
            { "fill-rule": "evenodd", fill: "currentColor" },
        ],
    ],
    note: [["M9.375 17.625h8.25V2.375H2.375v8.25m7 7-7-7m7 7v-7h-7", { stroke: "currentColor", "stroke-width": "1.25" }]],
    area: [
        ["M12 1.75H8V3h4z", { fill: "currentColor" }],
        ["M4 4v12h12V4zm10.75 1.25h-9.5v9.5h9.5z", { "fill-rule": "evenodd", fill: "currentColor" }],
        [
            "M17 14h1.25v4.25H14V17h3zM18.25 8H17v4h1.25zM1.75 8H3v4H1.75zM8 17h4v1.25H8zM14 3h3v3h1.25V1.75H14zM3 3v3H1.75V1.75H6V3zM6 17H3v-3H1.75v4.25H6z",
            { fill: "currentColor" },
        ],
    ],
    /** Engine `sidebar-toggle`: a pane split in two, lines in the left half. */
    sidebar: [
        ["M7 7.25H4V6h3zM7 10.25H4V9h3zM7 13.25H4V12h3z", { fill: "currentColor" }],
        [
            "M2.25 3C1.56 3 1 3.56 1 4.25v11.5c0 .69.56 1.25 1.25 1.25h15.5c.69 0 1.25-.56 1.25-1.25V4.25C19 3.56 18.44 3 17.75 3zm15.5 1.25H10v11.5h7.75zm-15.5 0h6.5v11.5h-6.5z",
            { "fill-rule": "evenodd", fill: "currentColor" },
        ],
    ],
    /** Engine annotations tab. */
    annotations: [
        [
            "M5 4.75v-3h13.25V15h-3v3.25H8.116l-.183-.183-6-6-.183-.183V4.75h.625zM6.25 6H3v5h6v6h5V6zm9 7.75v-9h-9V3H17v10.75zm-11.366-1.5 3.866 3.866V12.25z",
            { "fill-rule": "evenodd", fill: "currentColor" },
        ],
    ],
    /** Engine outline tab. */
    outline: [
        [
            "M2 3.25h1.25V2H2zM5 3.25h13V2H5zM3.25 7.25H2V6h1.25zM18 7.25H5V6h13zM6.25 11H5V9.75h1.25zM18 11H8V9.75h10zM3.25 18H2v-1.25h1.25zM18 18H5v-1.25h13zM5 14h1.25v-1.25H5zM8 14h10v-1.25H8z",
            { fill: "currentColor" },
        ],
    ],
    /** Engine magnifier of the sidebar search box (20px collapsed, 16px expanded). */
    find: [
        [
            "M12.75 7.5a5.25 5.25 0 1 1-10.5 0 5.25 5.25 0 0 1 10.5 0m-1.117 5.017a6.5 6.5 0 1 1 .884-.884L19 18.116l-.884.884z",
            { "fill-rule": "evenodd", fill: "currentColor" },
        ],
    ],
};

/** A 20px engine glyph: `highlight` / `underline` / `note` / `area` tool, `sidebar`, `annotations`, `find`. */
export function appendGlyph(
    doc: Document,
    parent: HTMLElement,
    name: keyof typeof GLYPHS_20,
): void {
    const svg = svgIcon(doc, "0 0 20 20");
    for (const [d, attrs] of GLYPHS_20[name] ?? []) svg.append(svgPath(doc, d, attrs));
    parent.append(svg);
}

/** The kebab (⋮) glyph of the annotation menu button. */
export function appendKebabIcon(doc: Document, parent: HTMLElement): void {
    const svg = svgIcon(doc, "0 0 16 16");
    for (const cx of [3.25, 8, 12.75]) {
        const circle = doc.createElementNS(SVG_NS, "circle");
        circle.setAttribute("cx", String(cx));
        circle.setAttribute("cy", "8");
        circle.setAttribute("r", "1.25");
        circle.setAttribute("fill", "currentColor");
        svg.append(circle);
    }
    parent.append(svg);
}

/** The engine's 8px chevron: the color dropdown's arrow, the outline's fold toggle. */
export function appendChevron8(doc: Document, parent: HTMLElement): void {
    const svg = svgIcon(doc, "0 0 8 8");
    svg.append(svgPath(doc, "m0 2.707 4 4 4-4L7.293 2 4 5.293.707 2z", { fill: "currentColor" }));
    parent.append(svg);
}

/** A downward chevron (the color dropdown's arrow). */
export function appendChevronIcon(doc: Document, parent: HTMLElement): void {
    const svg = svgIcon(doc, "0 0 16 16");
    svg.append(
        svgPath(doc, "M3.5 6l4.5 4.5L12.5 6", {
            stroke: "currentColor",
            "stroke-width": "1.5",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
        }),
    );
    parent.append(svg);
}

/** Engine `IconColor16`: rounded square with a subtle dark inner border. */
export function appendSwatchIcon(
    doc: Document,
    parent: HTMLElement,
    color: string,
): void {
    const svg = svgIcon(doc, "0 0 16 16");
    svg.append(
        svgPath(
            doc,
            "M1 3C1 1.89543 1.89543 1 3 1H13C14.1046 1 15 1.89543 15 3V13C15 14.1046 14.1046 15 13 15H3C1.89543 15 1 14.1046 1 13V3Z",
            { fill: color },
        ),
        svgPath(
            doc,
            "M1.5 3C1.5 2.17157 2.17157 1.5 3 1.5H13C13.8284 1.5 14.5 2.17157 14.5 3V13C14.5 13.8284 13.8284 14.5 13 14.5H3C2.17157 14.5 1.5 13.8284 1.5 13V3Z",
            { stroke: "black", "stroke-opacity": "0.1", "stroke-width": "0.5" },
        ),
    );
    parent.append(svg);
}

/**
 * Engine `IconNoteLarge`: the 24px dog-ear note shape. Filled with
 * `color`, black outline — the note icon and the comment indicator.
 */
export function appendNoteIcon(
    doc: Document,
    parent: HTMLElement,
    color: string,
): void {
    const svg = svgIcon(doc, "0 0 24 24");
    const polygon = (points: string, attrs: Record<string, string>): void => {
        const el = doc.createElementNS(SVG_NS, "polygon");
        el.setAttribute("points", points);
        for (const [key, value] of Object.entries(attrs)) {
            el.setAttribute(key, value);
        }
        svg.append(el);
    };
    polygon("0.5 0.5 23.5 0.5 23.5 23.5 11.5 23.5 0.5 12.5 0.5 0.5", {
        fill: color,
    });
    polygon("0.5 12.5 11.5 12.5 11.5 23.5 0.5 12.5", {
        fill: "#fff",
        opacity: "0.4",
    });
    svg.append(
        svgPath(doc, "M0,0V12.707L11.293,24H24V0ZM11,22.293,1.707,13H11ZM23,23H12V12H1V1H23Z", {
            fill: "#000",
        }),
    );
    parent.append(svg);
}

/* ---------- Unified pointer-drag gesture ---------- */

export interface DragGestureOptions {
    /** The initiating pointerdown event (its pointerId gets captured). */
    initialEvent: PointerEvent;
    /** Element that captures the pointer for the gesture's duration. */
    captureEl: HTMLElement;
    /** First move past the threshold (popups are hidden here). */
    onStart?: () => void;
    onMove: (ev: PointerEvent) => void;
    /** Listeners are already removed and `dragEl` restored when this runs. */
    onFinish: (ev: PointerEvent, moved: boolean) => void;
}

/**
 * The pointer-drag skeleton shared by note-icon drags and the area tool's
 * box gesture: pointer capture, click-vs-drag threshold, listener teardown.
 * Listeners attach to the capturing element's document so the gesture
 * survives fast pointer moves.
 */
export function runDragGesture(options: DragGestureOptions): void {
    const { initialEvent, captureEl, onStart, onMove, onFinish } = options;
    const listenEl = captureEl.ownerDocument;
    const start = { x: initialEvent.clientX, y: initialEvent.clientY };
    let moved = false;

    const onPointerMove = (ev: PointerEvent): void => {
        if (
            !moved &&
            Math.hypot(ev.clientX - start.x, ev.clientY - start.y) <
                DRAG_THRESHOLD_PX
        ) {
            return;
        }
        if (!moved) {
            moved = true;
            onStart?.();
        }
        onMove(ev);
    };
    const finish = (ev: PointerEvent): void => {
        listenEl.removeEventListener("pointermove", onPointerMove, true);
        listenEl.removeEventListener("pointerup", finish, true);
        listenEl.removeEventListener("pointercancel", finish, true);
        onFinish(ev, moved);
    };

    try {
        captureEl.setPointerCapture(initialEvent.pointerId);
    } catch {
        // Capture is best-effort; the gesture still works over the element.
    }
    listenEl.addEventListener("pointermove", onPointerMove, true);
    listenEl.addEventListener("pointerup", finish, true);
    listenEl.addEventListener("pointercancel", finish, true);
}
