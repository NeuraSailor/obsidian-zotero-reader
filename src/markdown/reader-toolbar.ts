/**
 * Zotero-style reader toolbar for one reading-mode Markdown view. The engine's
 * order (reader/src/pdf/src/toolbar.js, AGPL-3.0): the sidebar toggle on the
 * left, the annotation tools and the color dropdown as the center group, the
 * view toggles on the right. It lives inside Obsidian's
 * `.markdown-reading-view`, so it appears and disappears with reading mode on
 * its own.
 *
 * Metrics, glyphs and class names follow the engine's toolbar and its
 * stylesheet: 41px high, 28px buttons with 20px icons, a 40px dropdown button.
 */

import { setIcon } from "obsidian";

import {
    appendChevron8,
    appendGlyph,
    appendSwatchIcon,
    mkButton,
    mkEl,
} from "./annotation-shared";

export type Tool = "pointer" | "highlight" | "underline" | "note" | "area";

/** The four annotation tools, in toolbar order. */
export const TOOLS: ReadonlyArray<Exclude<Tool, "pointer">> = [
    "highlight",
    "underline",
    "note",
    "area",
];

const TITLES: Record<Exclude<Tool, "pointer">, string> = {
    highlight: "高亮文本",
    underline: "给文本加下划线",
    note: "便签",
    area: "选择区域",
};

/** Engine 20px swatch: rounded square with a faint inner border. */
function swatch20(doc: Document, color: string): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    const rect = (attrs: Record<string, string>): SVGRectElement => {
        const el = doc.createElementNS(ns, "rect");
        for (const [key, value] of Object.entries(attrs)) {
            el.setAttribute(key, value);
        }
        return el;
    };
    svg.append(
        rect({ x: "2", y: "2", width: "16", height: "16", rx: "2", fill: color }),
        rect({
            x: "2.5",
            y: "2.5",
            width: "15",
            height: "15",
            rx: "1.5",
            stroke: "currentColor",
            "stroke-opacity": "0.1",
        }),
    );
    return svg;
}

export interface ToolbarHandlers {
    getTool(): Tool;
    setTool(tool: Tool): void;
    getColor(): string;
    pickColor(): void;
    getShown(): boolean;
    toggleShown(): void;
    isSidebarOpen(): boolean;
    toggleSidebar(): void;
}

/** What the toolbar shows (the settings' component switches). */
export interface ToolbarFeatures {
    /** The note and area tools. */
    noteArea: boolean;
    /** The sidebar toggle at the left. */
    sidebar: boolean;
}

const ALL_TOOLS: ToolbarFeatures = { noteArea: true, sidebar: true };

export class ReaderToolbar {
    readonly el: HTMLElement;
    private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
    private readonly colorButton: HTMLButtonElement;
    private readonly shownButton: HTMLButtonElement;
    private readonly sidebarButton: HTMLButtonElement | null;

    constructor(
        private readonly doc: Document,
        private readonly handlers: ToolbarHandlers,
        features: ToolbarFeatures = ALL_TOOLS,
    ) {
        const bar = mkEl(doc, "div", "zr-scope zr-toolbar");
        const start = mkEl(doc, "div", "zr-toolbar-start");

        this.sidebarButton = features.sidebar
            ? mkButton(doc, "zr-toolbar-button zr-tool-sidebar", "批注侧栏")
            : null;
        if (this.sidebarButton) {
            appendGlyph(doc, this.sidebarButton, "sidebar");
            this.sidebarButton.addEventListener("click", () =>
                this.handlers.toggleSidebar(),
            );
            start.append(this.sidebarButton, mkEl(doc, "div", "zr-toolbar-divider"));
        }

        const tools = mkEl(doc, "div", "zr-toolbar-tools");
        for (const tool of TOOLS) {
            if (!features.noteArea && (tool === "note" || tool === "area")) continue;
            const button = mkButton(doc, `zr-toolbar-button zr-tool-${tool}`, TITLES[tool]);
            appendGlyph(doc, button, tool);
            button.addEventListener("click", () =>
                // Clicking the active tool puts the pointer back.
                this.handlers.setTool(this.handlers.getTool() === tool ? "pointer" : tool),
            );
            tools.append(button);
            this.toolButtons.set(tool, button);
        }
        tools.append(mkEl(doc, "div", "zr-toolbar-divider"));

        this.colorButton = mkButton(
            doc,
            "zr-toolbar-button zr-toolbar-dropdown-button",
            "选择颜色",
        );
        tools.append(this.colorButton);
        this.colorButton.addEventListener("click", () => this.handlers.pickColor());

        const end = mkEl(doc, "div", "zr-toolbar-end");
        this.shownButton = mkButton(doc, "zr-toolbar-button zr-tool-shown", "显示批注");
        this.shownButton.addEventListener("click", () => this.handlers.toggleShown());
        end.append(this.shownButton);

        bar.append(start, tools, end);
        // Nothing may reach Obsidian's reading-view handlers: its double
        // click detector switches the pane to source mode.
        for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
            bar.addEventListener(type, (event) => event.stopPropagation());
        }
        this.el = bar;
        this.sync();
    }

    /** Reflect tool, color and toggle states. */
    sync(): void {
        const tool = this.handlers.getTool();
        for (const [name, button] of this.toolButtons) {
            button.classList.toggle("active", name === tool);
        }
        this.colorButton.replaceChildren(
            swatch20(this.doc, this.handlers.getColor()),
        );
        const chevron = mkEl(this.doc, "span", "zr-chevron");
        appendChevron8(this.doc, chevron);
        this.colorButton.append(chevron);
        const shown = this.handlers.getShown();
        this.shownButton.classList.toggle("active", shown);
        this.shownButton.title = shown ? "隐藏批注" : "显示批注";
        setIcon(this.shownButton, shown ? "eye" : "eye-off");
        if (this.sidebarButton) {
            this.sidebarButton.title = this.handlers.isSidebarOpen()
                ? "隐藏批注侧栏"
                : "显示批注侧栏";
        }
    }

    destroy(): void {
        this.el.remove();
    }
}
