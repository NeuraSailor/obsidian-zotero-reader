/**
 * A stand-in for Obsidian's reading-mode renderer for the regression
 * harness. It reproduces exactly the behavior the annotation layer depends
 * on (read off obsidian.asar), and nothing more:
 *
 * - every section is rendered into its own element and handed to the
 *   post-processors with its source line range — progressively, ten
 *   sections per frame, whether or not it is anywhere near the viewport;
 * - a section is measured once rendered, wherever it is: rendered,
 *   unmeasured sections (and the one after each) are attached in order and
 *   measured by offset differences;
 * - only sections near the viewport (± max(viewport, 500 px)) stay
 *   attached; the others are detached and later re-attached unchanged;
 * - on a text change, a section whose HTML did not change is reused as is:
 *   same element, new line numbers, and *no* post-processor call;
 * - a render can be forced for everything (`rerender`), keeping elements.
 */

export interface SectionInfo {
    text: string;
    lineStart: number;
    lineEnd: number;
}

export interface PostProcessorContext {
    el: HTMLElement;
    sourcePath: string;
    /** The reading view's sizer — what identifies the view. */
    containerEl: HTMLElement;
    getSectionInfo(el: HTMLElement): SectionInfo | null;
}

interface Block {
    tag: string;
    html: string;
    start: number;
    end: number;
}

interface FakeSection {
    tag: string;
    html: string;
    /** Source line range, in Obsidian's shape. */
    start: { line: number };
    end: { line: number };
    el: HTMLElement;
    rendered: boolean;
    computed: boolean;
    height: number;
}

/* ---------- A small Markdown → HTML renderer ---------- */

const escapeHtml = (text: string): string =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(text: string): string {
    let out = escapeHtml(text);
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/==([^=]+)==/g, "<mark>$1</mark>");
    out = out.replace(/\[\[([^\]|]+)\]\]/g, (_m, target: string) => {
        const name = escapeHtml(target.split("/").pop()!);
        return `<a data-href="${name}" href="${name}" class="internal-link">${name}</a>`;
    });
    out = out.replace(/\$([^$\s][^$]*)\$/g, (_m, tex: string) => {
        const source = escapeHtml(tex);
        return `<span class="math math-inline" data-tex="${source}"><span>${source}</span></span>`;
    });
    return out;
}

const LIST = /^(-|\*|\d+\.)\s+/;

function isBlockStart(line: string): boolean {
    return (
        /^#{1,6}\s/.test(line) ||
        LIST.test(line) ||
        line.startsWith("> ") ||
        line.startsWith("```") ||
        line.trim() === "---" ||
        line.trim().startsWith("$$") ||
        line.includes("|")
    );
}

function table(lines: string[]): string {
    const cells = (line: string): string[] =>
        line
            .trim()
            .replace(/^\||\|$/g, "")
            .split("|")
            .map((cell) => cell.trim());
    const head = cells(lines[0]!);
    const rows = lines.slice(2).map(cells);
    return (
        "<table><thead><tr>" +
        head.map((cell) => `<th>${inline(cell)}</th>`).join("") +
        "</tr></thead><tbody>" +
        rows
            .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`)
            .join("") +
        "</tbody></table>"
    );
}

function parseBlocks(lines: string[]): Block[] {
    const blocks: Block[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i]!;
        if (!line.trim()) {
            i++;
            continue;
        }
        let end = i;
        let tag = "p";
        let html = "";
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
            tag = `h${heading[1]!.length}`;
            html = `<${tag}>${inline(heading[2]!)}</${tag}>`;
        } else if (line.startsWith("```")) {
            // The block spans both fences.
            let close = i + 1;
            while (close < lines.length && !lines[close]!.startsWith("```")) close++;
            end = Math.min(close, lines.length - 1);
            tag = "pre";
            html = `<pre><code>${escapeHtml(lines.slice(i + 1, close).join("\n"))}</code></pre>`;
        } else if (LIST.test(line)) {
            while (end + 1 < lines.length && LIST.test(lines[end + 1]!)) end++;
            tag = "ul";
            // `data-line` is relative to the section, as Obsidian writes it:
            // the section's HTML does not change when lines move above it.
            html =
                "<ul>" +
                lines
                    .slice(i, end + 1)
                    .map((item, k) => `<li data-line="${k}">${inline(item.replace(LIST, ""))}</li>`)
                    .join("") +
                "</ul>";
        } else if (line.startsWith("> ")) {
            while (end + 1 < lines.length && lines[end + 1]!.startsWith("> ")) end++;
            tag = "blockquote";
            html = `<blockquote>${lines
                .slice(i, end + 1)
                .map((quote) => `<p>${inline(quote.slice(2))}</p>`)
                .join("")}</blockquote>`;
        } else if (line.trim() === "---") {
            tag = "hr";
            html = "<hr>";
        } else if (line.trim().startsWith("$$")) {
            const tex = line.trim().replace(/^\$\$/, "").replace(/\$\$$/, "");
            html = `<div class="math math-block" data-tex="${escapeHtml(tex)}"><span>${escapeHtml(tex)}</span></div>`;
            tag = "div";
        } else if (line.includes("|") && i + 1 < lines.length && lines[i + 1]!.includes("-")) {
            while (end + 1 < lines.length && lines[end + 1]!.includes("|")) end++;
            tag = "table";
            html = table(lines.slice(i, end + 1));
        } else {
            while (end + 1 < lines.length && lines[end + 1]!.trim() && !isBlockStart(lines[end + 1]!)) end++;
            html = `<p>${lines.slice(i, end + 1).map(inline).join("\n")}</p>`;
        }
        blocks.push({ tag, html, start: i, end });
        i = end + 1;
    }
    return blocks;
}

/* ---------- The renderer ---------- */

const SECTIONS_PER_FRAME = 10;
const MAX_MEASURED_AT_ONCE = 100;
/** Obsidian's guess for a section it has not measured yet. */
const UNMEASURED_HEIGHT = 40;

export class FakeRenderer {
    sections: FakeSection[] = [];
    text = "";
    /** The file being rendered — it changes when the view shows another one. */
    sourcePath: string;
    readonly postProcessors: Array<(ctx: PostProcessorContext) => void> = [];

    private readonly sizerEl: HTMLElement;
    private readonly pusherEl: HTMLElement;
    private frame = 0;
    /** The sizer's width the measured heights belong to. */
    private measuredWidth = 0;

    constructor(readonly previewEl: HTMLElement, sourcePath: string) {
        this.sourcePath = sourcePath;
        this.sizerEl = previewEl.querySelector<HTMLElement>(".markdown-preview-sizer")!;
        this.pusherEl = this.sizerEl.querySelector<HTMLElement>(".markdown-preview-pusher")!;
        previewEl.addEventListener("scroll", () => this.updateVirtualDisplay(), { passive: true });
        // Like Obsidian: a width change reflows the text, so the measured
        // heights are taken again (the outline's jumps rely on them).
        const doc = previewEl.ownerDocument;
        this.measuredWidth = this.sizerEl.clientWidth;
        const ctor = (doc.defaultView as unknown as {
            ResizeObserver: typeof ResizeObserver;
        }).ResizeObserver;
        new ctor(() => {
            const width = this.sizerEl.clientWidth;
            if (width === this.measuredWidth) return;
            this.measuredWidth = width;
            this.remeasure();
        }).observe(this.sizerEl);
    }

    /** The text changed: reuse what did not, render the rest. */
    setText(text: string): void {
        this.text = text;
        const pool = [...this.sections];
        const next: FakeSection[] = [];
        for (const block of parseBlocks(text.split("\n"))) {
            const index = pool.findIndex((section) => section.html === block.html);
            if (index !== -1) {
                // Reused: same element, new lines, no re-render.
                const section = pool.splice(index, 1)[0]!;
                section.start = { line: block.start };
                section.end = { line: block.end };
                next.push(section);
                continue;
            }
            const el = document.createElement("div");
            el.classList.add(`el-${block.tag}`);
            next.push({
                tag: block.tag,
                html: block.html,
                start: { line: block.start },
                end: { line: block.end },
                el,
                rendered: false,
                computed: false,
                height: 0,
            });
        }
        this.sections = next;
        this.queueRender();
    }

    /** Re-render every section into the same elements (a settings change). */
    rerender(): void {
        for (const section of this.sections) {
            section.rendered = false;
            section.computed = false;
            section.el.replaceChildren();
        }
        this.queueRender();
    }

    queueRender(): void {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            this.onRender();
        });
    }

    private onRender(): void {
        let count = 0;
        for (const section of this.sections) {
            if (section.rendered) continue;
            section.el.innerHTML = section.html;
            section.rendered = true;
            this.postProcess(section);
            // Yield like Obsidian does; the rest renders on later frames.
            if (++count % SECTIONS_PER_FRAME === 0) {
                this.measureRendered();
                this.updateVirtualDisplay();
                this.queueRender();
                return;
            }
        }
        this.measureRendered();
        this.updateVirtualDisplay();
    }

    private postProcess(section: FakeSection): void {
        const context: PostProcessorContext = {
            el: section.el,
            sourcePath: this.sourcePath,
            containerEl: this.sizerEl,
            getSectionInfo: (el) => this.getSectionInfo(el),
        };
        for (const postProcessor of this.postProcessors) postProcessor(context);
    }

    getSectionInfo(el: HTMLElement): SectionInfo | null {
        const section = this.sections.find((s) => s.el === el || s.el.contains(el));
        return section
            ? { text: this.text, lineStart: section.start.line, lineEnd: section.end.line }
            : null;
    }

    /**
     * Obsidian measures a section once it is rendered, near the viewport or
     * not: rendered, unmeasured sections (and the one after each, for the
     * offset difference) are attached in order and measured; the virtual
     * display below then takes the far ones out again.
     */
    private measureRendered(): void {
        const attached: HTMLElement[] = [this.pusherEl];
        const fresh: FakeSection[] = [];
        let afterFresh = false;
        for (const section of this.sections) {
            const unmeasured = !section.computed && section.rendered;
            if (unmeasured) fresh.push(section);
            if (unmeasured || afterFresh) attached.push(section.el);
            afterFresh = unmeasured;
            if (fresh.length > MAX_MEASURED_AT_ONCE) break;
        }
        for (let i = 0; i < attached.length; i++) {
            if (this.sizerEl.children[i] !== attached[i]) {
                this.sizerEl.insertBefore(attached[i]!, this.sizerEl.children[i] ?? null);
            }
        }
        for (let i = 1; i < attached.length; i++) {
            const section = fresh.find((s) => s.el === attached[i]);
            if (!section) continue;
            const own = section.el.offsetTop;
            const next = attached[i + 1]
                ? (attached[i + 1] as HTMLElement).offsetTop
                : own + section.el.offsetHeight;
            section.height = next - own;
            section.computed = true;
        }
    }

    /** Obsidian's virtual window: keep the neighborhood of the viewport. */
    updateVirtualDisplay(): void {
        const scrollTop = this.previewEl.scrollTop;
        const margin = Math.max(this.previewEl.clientHeight, 500);
        const bottom = scrollTop + this.previewEl.clientHeight;
        let measured = 0;
        let measuredCount = 0;
        for (const section of this.sections) {
            if (section.height > 0) {
                measured += section.height;
                measuredCount++;
            }
        }
        // A section with no height of its own (a rule) counts as average.
        const guess = measuredCount > 0 ? measured / measuredCount : UNMEASURED_HEIGHT;
        const heightOf = (section: FakeSection): number =>
            section.computed ? (section.height === 0 ? guess : section.height) : guess;

        const keep: HTMLElement[] = [this.pusherEl];
        let offset = this.pusherEl.offsetHeight;
        let spaceBefore = 0;
        let started = false;
        for (const section of this.sections) {
            const height = heightOf(section);
            const visible =
                section.rendered && offset + height >= scrollTop - margin && offset <= bottom + margin;
            if (visible) {
                keep.push(section.el);
                started = true;
            } else {
                if (!started) spaceBefore += height;
                section.el.remove();
            }
            offset += height;
        }
        this.pusherEl.style.marginBottom = `${Math.max(0, spaceBefore)}px`;
        this.sizerEl.style.minHeight = `${Math.max(0, offset - 1)}px`;
        for (let i = 0; i < keep.length; i++) {
            if (this.sizerEl.children[i] !== keep[i]) {
                this.sizerEl.insertBefore(keep[i]!, this.sizerEl.children[i] ?? null);
            }
        }
    }

    /** Scroll so that the section containing `line` starts the viewport. */
    applyScroll(line: number): boolean {
        let offset = this.pusherEl.offsetHeight;
        for (const section of this.sections) {
            if (!section.computed) return false;
            if (line >= section.start.line && line <= section.end.line) {
                this.previewEl.scrollTop = offset;
                this.updateVirtualDisplay();
                return true;
            }
            offset += section.height;
        }
        return false;
    }

    /** The source line at the top of the scroller (Obsidian's preview `getScroll`). */
    getScroll(): number | null {
        const scrollTop = this.previewEl.scrollTop;
        let offset = this.pusherEl.offsetHeight;
        for (const section of this.sections) {
            const lines = Math.max(1, section.end.line - section.start.line + 1);
            const height = section.height;
            if (scrollTop < offset + height) {
                const within = height > 0 ? (scrollTop - offset) / height : 0;
                return section.start.line + Math.min(Math.max(within, 0), 1) * lines;
            }
            offset += height;
        }
        const last = this.sections[this.sections.length - 1];
        return last ? last.end.line : null;
    }

    /** Measure everything afresh right now — harness diagnostics. */
    remeasure(): void {
        for (const section of this.sections) {
            section.computed = false;
            section.height = 0;
        }
        this.measureRendered();
        this.updateVirtualDisplay();
    }

    /** Resolves once every section is rendered and the view has laid out. */
    settled(): Promise<void> {
        return new Promise((resolve) => {
            const frames = (): void => {
                requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            };
            const check = (): void => {
                if (this.sections.every((section) => section.rendered)) frames();
                else setTimeout(check, 16);
            };
            check();
        });
    }
}
