/**
 * The annotations sidebar of one reading view — the Zotero reader's own
 * (reader/src/pdf/src/sidebar, AGPL-3.0), restated as a pane inside the
 * reading view:
 *
 * - a 40px toolbar (engine `.sidebar-toolbar`): the annotations and outline
 *   tabs, and the search box that unfolds when focused (engine `.search-box`);
 * - the annotations pane: the flat list of annotation cards (engine
 *   `.annotations`) in document order, and the filter pane (engine
 *   `.selector`: colors, tags) at the bottom;
 * - the outline pane (engine `#outlineView`): the note's headings as a tree,
 *   the heading at the top of the view highlighted as the view scrolls —
 *   Dynamic Outline's follow-the-reading behaviour — with per-node folding,
 *   a filter, and click-to-scroll.
 *
 * Each card is the engine's `.annotation > .preview`: header (type icon,
 * location, ⋯ menu), the area snapshot, the quoted text behind a colored
 * blockquote bar, the comment, and the tags row — as in the engine, the
 * comment and the tags row exist only while the card is the one selected
 * annotation (the comment at once as an editor) or already has a comment /
 * tags; an unselected card without them shows just the quote. Clicking a
 * card navigates to the annotation; Ctrl / Shift-click builds a
 * multi-selection for the context menu. With the sidebar open an annotation
 * selected on the page is selected here (engine: the popup is shown only
 * while the sidebar is closed).
 */

import type { App } from "obsidian";
import type { AnnotationJSON } from "types/zotero-reader";
import type { ReadingAnnotations } from "markdown/annotation-controller";
import { ANNOTATION_COLORS, DEFAULT_ANNOTATION_COLOR } from "markdown/anchor";
import {
    appendChevron8,
    appendGlyph,
    appendKebabIcon,
    appendSwatchIcon,
    appendTypeIcon,
    mkButton,
    mkEl,
} from "markdown/annotation-shared";
import { typeIconName } from "markdown/annotation-floating";
import { beginTagEdit, createTagsRow } from "markdown/tag-row";
import type { AnnotationStore } from "markdown/annotation-store";

/** What the sidebar takes from the plugin beyond its own view. */
export interface SidebarContext {
    readonly app: App;
    tagSuggestions(): string[];
    /** Load the stored snapshot of an area annotation into memory. */
    ensureAreaImage(annotation: AnnotationJSON): Promise<void>;
    /** Whether the outline pane (and its tab) exists. */
    outline: boolean;
}

/** A heading of the note, as Obsidian's metadata cache knows it. */
interface OutlineHeading {
    title: string;
    level: number;
    line: number;
}

interface OutlineNode extends OutlineHeading {
    children: OutlineNode[];
}

export class AnnotationSidebar {
    readonly el: HTMLElement;
    private readonly searchBox: HTMLElement;
    private readonly input: HTMLInputElement;
    private readonly tabAnnotations: HTMLButtonElement;
    private readonly tabOutline: HTMLButtonElement | null;
    private readonly annotationsPane: HTMLElement;
    private readonly outlinePane: HTMLElement;
    private readonly listEl: HTMLElement;
    private readonly filterEl: HTMLElement;
    private readonly outlineEl: HTMLElement;
    private readonly selected = new Set<string>();
    private readonly expanded = new Set<string>();
    private readonly editingTags = new Set<string>();
    private readonly colorFilter = new Set<string>();
    private readonly tagFilter = new Set<string>();
    /** Which pane the tab bar shows (engine `sidebarView`). */
    private view: "annotations" | "outline" = "annotations";
    private query = "";
    private outlineQuery = "";
    /** Outline headings folded away, by line; all unfolded by default. */
    private readonly folded = new Set<number>();
    /** Outline items on screen, by heading line. */
    private readonly outlineItems = new Map<number, HTMLElement>();
    /** The heading the reading position currently belongs to, by line. */
    private activeHeading: number | null = null;
    private lastScrolledId: string | undefined;
    /** Comments typed in a card's editor but not saved yet, by annotation id. */
    private readonly drafts = new Map<string, string>();

    constructor(
        private readonly controller: ReadingAnnotations,
        private readonly context: SidebarContext,
    ) {
        const doc = controller.doc;
        const el = mkEl(doc, "div", "zr-scope zr-sidebar");

        // Engine `.sidebar-toolbar`.
        const toolbar = mkEl(doc, "div", "zr-sidebar-toolbar");
        const start = mkEl(doc, "div", "zr-start");
        start.setAttribute("role", "tablist");
        this.tabAnnotations = mkButton(
            doc,
            "zr-toolbar-button zr-tab zr-tab-annotations active",
            "批注",
        );
        this.tabAnnotations.setAttribute("role", "tab");
        this.tabAnnotations.setAttribute("aria-selected", "true");
        appendGlyph(doc, this.tabAnnotations, "annotations");
        this.tabAnnotations.addEventListener("click", () => this.setView("annotations"));
        // The outline tab exists only while the module offers it.
        this.tabOutline = context.outline
            ? mkButton(doc, "zr-toolbar-button zr-tab zr-tab-outline", "大纲")
            : null;
        if (this.tabOutline) {
            this.tabOutline.setAttribute("role", "tab");
            this.tabOutline.setAttribute("aria-selected", "false");
            appendGlyph(doc, this.tabOutline, "outline");
            this.tabOutline.addEventListener("click", () => this.setView("outline"));
            // Engine: a double click on the tab unfolds or folds the whole tree.
            this.tabOutline.addEventListener("dblclick", () => this.toggleAllFolds());
        }
        start.append(this.tabAnnotations);
        if (this.tabOutline) start.append(this.tabOutline);

        this.searchBox = mkEl(doc, "div", "zr-search-box");
        const magnifier = mkEl(doc, "div", "zr-btn");
        appendGlyph(doc, magnifier, "find");
        magnifier.addEventListener("click", () => this.input.focus());
        this.input = mkEl(doc, "input") as HTMLInputElement;
        this.input.type = "text";
        this.input.placeholder = "搜索批注…";
        this.input.setAttribute("aria-label", "搜索批注");
        this.input.autocomplete = "off";
        this.input.addEventListener("focus", () => this.searchBox.classList.add("is-expanded"));
        this.input.addEventListener("blur", () => {
            if (!this.input.value) this.searchBox.classList.remove("is-expanded");
        });
        this.input.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || !this.input.value) return;
            // The reader's Escape handler must not see this one.
            event.stopPropagation();
            this.setQuery("");
        });
        this.input.addEventListener("input", () => this.setQuery(this.input.value));
        const clear = mkEl(doc, "div", "zr-btn zr-clear");
        clear.setAttribute("role", "button");
        clear.setAttribute("aria-label", "清除");
        clear.title = "清除";
        clear.append(clear14(doc));
        clear.addEventListener("click", () => {
            this.setQuery("");
            this.input.focus();
        });
        this.searchBox.append(magnifier, this.input, clear);
        toolbar.append(start, this.searchBox);

        this.listEl = mkEl(doc, "div", "zr-annotations");
        this.filterEl = mkEl(doc, "div", "zr-selector");
        this.annotationsPane = mkEl(doc, "div", "zr-view-wrapper zr-view-annotations");
        this.annotationsPane.append(this.listEl, this.filterEl);
        this.outlineEl = mkEl(doc, "div", "zr-outline-view");
        this.outlinePane = mkEl(doc, "div", "zr-view-wrapper zr-view-outline");
        this.outlinePane.append(this.outlineEl);
        el.dataset.view = this.view;
        el.append(toolbar, this.annotationsPane, this.outlinePane);
        // Nothing may reach Obsidian's reading-view handlers: its double
        // click detector switches the pane to source mode.
        for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
            el.addEventListener(type, (event) => event.stopPropagation());
        }
        this.el = el;
    }

    /** Switch panes like the engine's tab bar; the search box follows. */
    private setView(view: "annotations" | "outline"): void {
        if (this.view === view) return;
        if (view === "outline" && !this.context.outline) return;
        this.view = view;
        this.el.dataset.view = view;
        this.tabAnnotations.classList.toggle("active", view === "annotations");
        this.tabOutline?.classList.toggle("active", view === "outline");
        this.tabAnnotations.setAttribute("aria-selected", String(view === "annotations"));
        this.tabOutline?.setAttribute("aria-selected", String(view === "outline"));
        this.input.value = view === "outline" ? this.outlineQuery : this.query;
        this.input.placeholder = view === "outline" ? "搜索大纲…" : "搜索批注…";
        this.input.setAttribute("aria-label", view === "outline" ? "搜索大纲" : "搜索批注");
        this.searchBox.classList.toggle(
            "is-expanded",
            !!this.input.value || this.controller.doc.activeElement === this.input,
        );
        this.render();
        // A switch to the outline shows where reading stopped.
        this.controller.scheduleSync();
    }

    private setQuery(query: string): void {
        if (this.view === "outline") this.outlineQuery = query;
        else this.query = query;
        this.input.value = query;
        // With a query or the focus the box stays unfolded (engine).
        this.searchBox.classList.toggle(
            "is-expanded",
            !!query || this.controller.doc.activeElement === this.input,
        );
        this.render();
    }

    /* ================================================================ */
    /*  List                                                             */
    /* ================================================================ */

    render(): void {
        this.renderAnnotations();
        // The outline is only worth building while its pane is on screen.
        if (this.context.outline && this.view === "outline") this.renderOutline();
    }

    private renderAnnotations(): void {
        const doc = this.controller.doc;
        const store = this.controller.store;

        for (const id of [...this.selected]) {
            if (!store?.get(id)) this.selected.delete(id);
        }
        for (const id of [...this.expanded]) {
            if (!store?.get(id)) this.expanded.delete(id);
        }
        for (const id of [...this.editingTags]) {
            const row = this.listEl.querySelector<HTMLElement>(
                `.zr-annotation[data-id="${CSS.escape(id)}"] .zr-tags`,
            );
            if (!row?.classList.contains("is-editing")) this.editingTags.delete(id);
        }
        const edited = this.editedId();
        // The list is rebuilt in place. An editor that is going away saves
        // what was typed in it; one that stays keeps the caret.
        const leaving = new Map<string, string>();
        for (const [id, draft] of [...this.drafts]) {
            if (!store?.get(id)) this.drafts.delete(id);
            else if (id !== edited) {
                this.drafts.delete(id);
                leaving.set(id, draft);
            }
        }
        const caret = this.controller.doc.activeElement as HTMLTextAreaElement | null;
        const typing =
            caret && caret.tagName === "TEXTAREA" && this.listEl.contains(caret)
                ? { id: caret.dataset.annotationId ?? "", at: caret.selectionStart ?? 0 }
                : null;
        this.listEl.replaceChildren();
        this.filterEl.replaceChildren();
        this.filterEl.style.display = "none";

        if (!store) return;
        const all = store.list();
        const colors = new Set<string>();
        const tags = new Set<string>();
        for (const ann of all) {
            colors.add(ann.color ?? DEFAULT_ANNOTATION_COLOR);
            for (const tag of ann.tags ?? []) tags.add(tag.name);
        }
        const needle = this.query.trim().toLowerCase();
        const visible = all.filter((ann) => {
            if (this.colorFilter.size > 0 && !this.colorFilter.has(ann.color ?? DEFAULT_ANNOTATION_COLOR)) {
                return false;
            }
            const names = (ann.tags ?? []).map((tag) => tag.name);
            if (this.tagFilter.size > 0 && !names.some((name) => this.tagFilter.has(name))) {
                return false;
            }
            if (!needle) return true;
            return [ann.text, ann.comment, ann.pageLabel, ...names]
                .filter(Boolean)
                .some((value) => value!.toLowerCase().includes(needle));
        });

        if (all.length === 0) {
            this.listEl.append(mkEl(doc, "div", "zr-empty", "创建批注后，会显示在这里。"));
            return;
        }
        if (visible.length === 0) {
            this.listEl.append(mkEl(doc, "div", "zr-empty", "没有符合条件的批注。"));
        }
        const pageSelection = this.controller.selection;
        let scrollTarget: HTMLElement | undefined;
        for (const ann of visible) {
            const card = this.renderCard(ann, store, ann.id === edited);
            const onPage = !!pageSelection?.has(ann.id);
            if (onPage || this.selected.has(ann.id)) card.classList.add("is-selected");
            if (onPage && this.selected.size === 0) scrollTarget = card;
            this.listEl.append(card);
        }
        if (scrollTarget && this.lastScrolledId !== scrollTarget.dataset.id) {
            this.lastScrolledId = scrollTarget.dataset.id;
            scrollTarget.scrollIntoView({ block: "nearest" });
        }
        if (typing) {
            const textarea = this.listEl.querySelector<HTMLTextAreaElement>(
                `.zr-annotation[data-id="${CSS.escape(typing.id)}"] textarea`,
            );
            if (textarea) {
                textarea.focus();
                textarea.setSelectionRange(typing.at, typing.at);
            }
        }
        for (const [id, draft] of leaving) {
            const ann = store.get(id);
            if (ann && draft !== (ann.comment ?? "")) store.update(id, { comment: draft });
        }

        if (colors.size > 1 || tags.size > 0) this.renderFilter(colors, tags, visible);
    }

    /**
     * The one annotation whose card is expanded. Engine `expansionState`: 1
     * for a single selection (on the page or in the list), 0 for none or
     * several — a multi-selection is only highlighted.
     */
    private editedId(): string | undefined {
        const ids = new Set([...(this.controller.selection ?? []), ...this.selected]);
        return ids.size === 1 ? ids.values().next().value : undefined;
    }

    /** Put the caret in the comment editor of a card (a note just made). */
    focusComment(id: string): void {
        const textarea = this.listEl.querySelector<HTMLTextAreaElement>(
            `.zr-annotation[data-id="${CSS.escape(id)}"] textarea`,
        );
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }

    /** One annotation card (engine `.annotation`); `edited` while it is the one selected. */
    private renderCard(
        ann: AnnotationJSON,
        store: AnnotationStore,
        edited: boolean,
    ): HTMLElement {
        const doc = this.controller.doc;
        const card = mkEl(doc, "div", "zr-annotation");
        card.dataset.id = ann.id;
        if (!store.isLocated(ann.id)) {
            card.classList.add("is-unlocated");
            card.title = "未找到该批注在原文中的位置";
        }
        const color = ann.color ?? DEFAULT_ANNOTATION_COLOR;

        const preview = mkEl(doc, "div", "zr-preview");
        const header = mkEl(doc, "header", "zr-header");
        header.title = `修改于 ${ann.dateModified ?? ""}`;
        const start = mkEl(doc, "div", "zr-start");
        const icon = mkEl(doc, "div", `zr-icon zr-icon-${typeIconName(ann.type)}`);
        icon.style.color = color;
        appendTypeIcon(doc, icon, typeIconName(ann.type));
        const page = mkEl(doc, "div", "zr-page");
        page.append(mkEl(doc, "div", undefined, "位置"));
        const label = mkEl(doc, "div", "zr-label", this.controller.annotationLabel(ann));
        label.title = label.textContent ?? "";
        page.append(label);
        start.append(icon, page);
        const end = mkEl(doc, "div", "zr-end");
        const more = mkButton(doc, "zr-more", "批注菜单");
        appendKebabIcon(doc, more);
        more.addEventListener("click", (event) => {
            event.stopPropagation();
            const r = more.getBoundingClientRect();
            this.menuFor(ann.id, { x: r.left, y: r.bottom + 4 });
        });
        end.append(more);
        header.append(start, end);
        preview.append(header);

        if (ann.type === "image") {
            const image = mkEl(doc, "div", "zr-image");
            if (ann.image) {
                const img = mkEl(doc, "img") as HTMLImageElement;
                img.src = ann.image;
                img.alt = "区域截图";
                image.append(img);
            } else {
                image.append(mkEl(doc, "span", "zr-image-pending", "正在读取截图…"));
                void this.context.ensureAreaImage(ann).then(() => {
                    if (ann.image) this.render();
                });
            }
            preview.append(image);
        }

        if (ann.text) {
            const text = mkEl(doc, "div", "zr-text");
            const border = mkEl(doc, "div", "zr-blockquote-border");
            border.style.backgroundColor = color;
            const content = mkEl(
                doc,
                "div",
                `zr-content${this.expanded.has(ann.id) ? " is-expanded" : ""}`,
                ann.text,
            );
            content.addEventListener("click", (event) => {
                event.stopPropagation();
                if (this.expanded.has(ann.id)) this.expanded.delete(ann.id);
                else this.expanded.add(ann.id);
                content.classList.toggle("is-expanded");
            });
            text.append(border, content);
            preview.append(text);
        }

        // Engine card states: the comment and the tags row exist while the
        // card is the one selected annotation — the comment at once as an
        // editor — or as soon as the annotation has a comment / tags.
        if (edited || ann.comment) preview.append(this.commentBlock(ann, store, edited));
        if (edited || (ann.tags?.length ?? 0) > 0) preview.append(this.tagsRow(ann, store));
        card.append(preview);

        card.addEventListener("click", (event) => {
            if ((event.target as Element).closest("button, input, textarea")) return;
            if (event.ctrlKey || event.metaKey || event.shiftKey) {
                if (this.selected.has(ann.id)) this.selected.delete(ann.id);
                else this.selected.add(ann.id);
                this.render();
                return;
            }
            this.selected.clear();
            this.controller.navigateTo(ann.id);
            this.render();
        });
        card.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            this.menuFor(ann.id, { x: event.clientX, y: event.clientY });
        });
        return card;
    }

    /** The tags row (engine `.preview .tags`): the tags, or the "add" prompt. */
    private tagsRow(ann: AnnotationJSON, store: AnnotationStore): HTMLElement {
        const tags = createTagsRow(this.controller.doc, ann);
        tags.addEventListener("click", (event) => {
            event.stopPropagation();
            this.editingTags.add(ann.id);
            this.startTagEdit(tags, ann, store);
        });

        // The list is rebuilt on every change: a row that was being edited
        // goes on being edited on its new card.
        if (this.editingTags.has(ann.id)) this.startTagEdit(tags, ann, store);
        return tags;
    }

    /**
     * The comment of a card (engine `hr`): the editor while the card is
     * expanded, else the text alone — a click on it reaches the card, which
     * selects the annotation.
     */
    private commentBlock(
        ann: AnnotationJSON,
        store: AnnotationStore,
        editable: boolean,
    ): HTMLElement {
        const doc = this.controller.doc;
        const comment = mkEl(doc, "div", "zr-comment");
        if (!editable) {
            if (ann.comment) {
                comment.append(mkEl(doc, "div", "zr-comment-text", ann.comment));
            }
            return comment;
        }
        const editor = mkEl(doc, "div", "zr-editor");
        const textarea = mkEl(doc, "textarea", "zr-content") as HTMLTextAreaElement;
        textarea.dataset.annotationId = ann.id;
        textarea.placeholder = "添加评论…";
        // What was typed before a rebuild is kept.
        textarea.value = this.drafts.get(ann.id) ?? ann.comment ?? "";
        textarea.rows = 1;
        textarea.addEventListener("input", () => this.drafts.set(ann.id, textarea.value));
        textarea.addEventListener("blur", () => this.flushComment(ann.id, store));
        textarea.addEventListener("keydown", (event) => {
            if (event.key === "Escape") textarea.blur();
        });
        // Editing is not navigating: the card must not act on these clicks.
        comment.addEventListener("pointerdown", (event) => event.stopPropagation());
        comment.addEventListener("click", (event) => event.stopPropagation());
        editor.append(textarea);
        comment.append(editor);
        return comment;
    }

    /** Save the comment typed in a card's editor once it is left. */
    private flushComment(id: string, store: AnnotationStore): void {
        const draft = this.drafts.get(id);
        if (draft === undefined) return;
        this.drafts.delete(id);
        const ann = store.get(id);
        if (ann && draft !== (ann.comment ?? "")) store.update(id, { comment: draft });
    }

    private startTagEdit(
        button: HTMLElement,
        ann: AnnotationJSON,
        store: AnnotationStore,
    ): void {
        beginTagEdit(this.controller.doc, this.controller.win, button, ann, {
            app: this.context.app,
            tagSuggestions: () => this.context.tagSuggestions(),
            setTags: (id, tags) => store.update(id, { tags }),
        });
    }

    /** Annotation context menu for one card, or for the multi-selection. */
    private menuFor(id: string, at: { x: number; y: number }): void {
        let ids: string[];
        if (this.selected.has(id)) {
            ids = [...this.selected];
        } else {
            this.selected.clear();
            ids = [id];
            this.render();
        }
        this.controller.openAnnotationsMenu(ids, at);
    }

    /** Filter pane: color swatches and tag chips (engine `.selector`). */
    private renderFilter(
        colors: ReadonlySet<string>,
        tags: ReadonlySet<string>,
        visible: readonly AnnotationJSON[],
    ): void {
        const doc = this.controller.doc;
        const activeColors = new Set<string>();
        const activeTags = new Set<string>();
        for (const ann of visible) {
            activeColors.add(ann.color ?? DEFAULT_ANNOTATION_COLOR);
            for (const tag of ann.tags ?? []) activeTags.add(tag.name);
        }
        if (colors.size > 1) {
            const row = mkEl(doc, "div", "zr-selector-colors");
            for (const [name, color] of ANNOTATION_COLORS) {
                if (!colors.has(color)) continue;
                const chip = mkButton(
                    doc,
                    `zr-selector-color${this.colorFilter.has(color) ? " is-selected" : ""}${
                        activeColors.has(color) ? "" : " is-inactive"
                    }`,
                    name,
                );
                appendSwatchIcon(doc, chip, color);
                chip.addEventListener("click", () => {
                    if (this.colorFilter.has(color)) this.colorFilter.delete(color);
                    else this.colorFilter.add(color);
                    this.render();
                });
                row.append(chip);
            }
            this.filterEl.append(row);
        }
        if (tags.size > 0) {
            const row = mkEl(doc, "div", "zr-selector-tags");
            for (const tag of [...tags].sort()) {
                const chip = mkButton(
                    doc,
                    `zr-selector-tag${this.tagFilter.has(tag) ? " is-selected" : ""}${
                        activeTags.has(tag) ? "" : " is-inactive"
                    }`,
                    tag,
                );
                chip.textContent = tag;
                chip.addEventListener("click", () => {
                    if (this.tagFilter.has(tag)) this.tagFilter.delete(tag);
                    else this.tagFilter.add(tag);
                    this.render();
                });
                row.append(chip);
            }
            this.filterEl.append(row);
        }
        this.filterEl.style.display = "flex";
    }

    /* ================================================================ */
    /*  Outline (engine `#outlineView`)                                  */
    /* ================================================================ */

    /** The note's headings, from Obsidian's metadata cache (all of them, rendered or not). */
    private headings(): OutlineHeading[] {
        const file = this.controller.view.file;
        if (!file) return [];
        const cache = this.controller.app.metadataCache.getFileCache(file);
        return (cache?.headings ?? []).map((heading) => ({
            title: heading.heading,
            level: heading.level,
            line: heading.position.start.line,
        }));
    }

    /** Headings as a tree: each one belongs to the closest heading above it. */
    private outlineTree(): OutlineNode[] {
        const roots: OutlineNode[] = [];
        const stack: OutlineNode[] = [];
        for (const heading of this.headings()) {
            const node: OutlineNode = { ...heading, children: [] };
            while (stack.length > 0 && stack[stack.length - 1]!.level >= node.level) {
                stack.pop();
            }
            const parent = stack[stack.length - 1];
            (parent ? parent.children : roots).push(node);
            stack.push(node);
        }
        return roots;
    }

    private renderOutline(): void {
        const doc = this.controller.doc;
        this.outlineItems.clear();
        this.outlineEl.replaceChildren();
        const roots = this.outlineTree();
        if (roots.length === 0) {
            this.outlineEl.append(mkEl(doc, "div", "zr-empty", "本文没有标题。"));
            return;
        }
        const needle = this.outlineQuery.trim().toLowerCase();
        this.outlineEl.append(this.outlineList(roots, needle));
        this.applyActive(false);
    }

    /** Whether a node matches the filter itself, or through a descendant. */
    private outlineMatches(node: OutlineNode, needle: string): boolean {
        if (!needle) return true;
        return (
            node.title.toLowerCase().includes(needle) ||
            node.children.some((child) => this.outlineMatches(child, needle))
        );
    }

    /**
     * One `<ul>` of the tree (engine `Cr`): `.toggle` unfolds a branch, the
     * title navigates to its heading. A filter keeps the paths to matches
     * unfolded and mutes the ancestors that matched only through a child.
     */
    private outlineList(nodes: OutlineNode[], needle: string): HTMLElement {
        const doc = this.controller.doc;
        const ul = mkEl(doc, "ul");
        for (const node of nodes) {
            if (needle && !this.outlineMatches(node, needle)) continue;
            const li = mkEl(doc, "li");
            const item = mkEl(doc, "div", "item");
            item.dataset.line = String(node.line);
            const hasChildren = node.children.length > 0;
            const expanded = needle
                ? node.children.some((child) => this.outlineMatches(child, needle))
                : hasChildren && !this.folded.has(node.line);
            if (hasChildren) item.classList.add("expandable");
            if (expanded) item.classList.add("expanded");
            if (needle && !node.title.toLowerCase().includes(needle)) {
                item.classList.add("unmatched");
            }
            const toggle = mkEl(doc, "div", "toggle");
            if (hasChildren && (!needle || expanded)) {
                appendChevron8(doc, toggle);
                toggle.addEventListener("click", (event) => {
                    event.stopPropagation();
                    if (needle) return; // a filtered tree stays unfolded
                    if (this.folded.has(node.line)) this.folded.delete(node.line);
                    else this.folded.add(node.line);
                    this.renderOutline();
                });
            }
            const title = mkEl(doc, "div", "title", node.title);
            title.title = node.title;
            title.addEventListener("click", () => this.navigateToHeading(node.line));
            item.append(toggle, title);
            li.append(item);
            if (hasChildren && expanded) {
                const children = mkEl(doc, "div", "children");
                children.append(this.outlineList(node.children, needle));
                li.append(children);
            }
            ul.append(li);
            this.outlineItems.set(node.line, item);
        }
        return ul;
    }

    /**
     * The reading position moved to `line`: the last heading above it is the
     * active one; a folded branch shows its folded node as active (engine
     * `currentOutlinePath`). The active item is kept in view.
     */
    follow(line: number | null): void {
        if (
            !this.context.outline ||
            this.view !== "outline" ||
            typeof line !== "number" ||
            !Number.isFinite(line)
        ) {
            return;
        }
        let active: number | null = null;
        for (const heading of this.headings()) {
            if (heading.line <= line) active = heading.line;
            else break;
        }
        if (active === this.activeHeading) return;
        this.activeHeading = active;
        this.applyActive(true);
    }

    /** Highlight the deepest visible heading at or above the active one. */
    private applyActive(scroll: boolean): void {
        const active = this.activeHeading;
        let target: HTMLElement | undefined;
        let targetLine = Number.NEGATIVE_INFINITY;
        for (const [line, item] of this.outlineItems) {
            if (active !== null && line <= active && line > targetLine) {
                target = item;
                targetLine = line;
            }
        }
        for (const item of Array.from(this.outlineEl.querySelectorAll<HTMLElement>(".item.active"))) {
            if (item !== target) item.classList.remove("active");
        }
        if (target && !target.classList.contains("active")) {
            target.classList.add("active");
            if (scroll) target.scrollIntoView({ block: "nearest" });
        }
    }

    /** An outline click: the heading becomes active at once, the view follows. */
    private navigateToHeading(line: number): void {
        this.activeHeading = line;
        this.applyActive(true);
        this.controller.goToLine(line);
    }

    /** Engine: double-clicking the tab unfolds everything, or folds it. */
    private toggleAllFolds(): void {
        if (!this.context.outline) return;
        const nodes: OutlineNode[] = [];
        const collect = (list: readonly OutlineNode[]): void => {
            for (const node of list) {
                nodes.push(node);
                collect(node.children);
            }
        };
        collect(this.outlineTree());
        const branches = nodes.filter((node) => node.children.length > 0);
        const anyFolded = branches.some((node) => this.folded.has(node.line));
        this.folded.clear();
        if (!anyFolded) for (const node of branches) this.folded.add(node.line);
        this.renderOutline();
    }
}

/** Engine clear icon of the search box: a gray disc with a white ×. */
function clear14(doc: Document): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 14 14");
    const circle = doc.createElementNS(ns, "circle");
    circle.setAttribute("cx", "7");
    circle.setAttribute("cy", "7");
    circle.setAttribute("r", "7");
    circle.setAttribute("fill", "gray");
    const path = doc.createElementNS(ns, "path");
    path.setAttribute("stroke", "#fff");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("d", "m4 4 6 6M10 4l-6 6");
    svg.append(circle, path);
    return svg;
}
