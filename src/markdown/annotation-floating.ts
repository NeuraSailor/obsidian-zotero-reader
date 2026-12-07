/**
 * Floating annotation UI, restating the Zotero reader's own components
 * (reader/src/common/components/view-popup.jsx, AGPL-3.0):
 *
 * - the selection popup (`selection-popup`): the 8 color swatches and the
 *   highlight / underline mode toggle that appear next to a text selection;
 * - the annotation popup (`annotation-popup`): header (type icon, location,
 *   ⋯ menu), comment editor and tags row of one annotation;
 * - {@linkcode placePopup}, the placement algorithm both share: centered
 *   below the anchor rect, flipped above / sideways when it does not fit,
 *   kept `padding` px away from the window edges.
 *
 * Class names carry a `zr-` prefix so Obsidian's own `.tag` / `.header` /
 * `button` rules never leak into these popups; the structure and metrics
 * are the engine's.
 */

import type { App } from "obsidian";
import type { AnnotationJSON } from "types/zotero-reader";
import { ANNOTATION_COLORS, DEFAULT_ANNOTATION_COLOR } from "./anchor";
import {
    appendKebabIcon,
    appendSwatchIcon,
    appendTypeIcon,
    mkButton,
    mkEl,
} from "./annotation-shared";
import type { AnnotationMode } from "./annotation-shared";
import { beginTagEdit, createTagsRow } from "./tag-row";

export interface FloatingHost {
    readonly doc: Document;
    readonly win: Window;
    readonly app: App;
    getAnnotation(id: string): AnnotationJSON | undefined;
    mode(): AnnotationMode;
    setMode(mode: AnnotationMode): void;
    /** Selection popup: apply `color` to the current selection. */
    createFromSelection(color: string): void;
    updateAnnotation(id: string, patch: Partial<AnnotationJSON>): void;
    /** Replace an annotation's tag list. */
    setTags(id: string, tags: Array<{ name: string; color?: string }>): void;
    /** Known tag names for autocomplete. */
    tagSuggestions(): string[];
    /** The ⋯ button: open the annotation menu at `anchor`. */
    openAnnotationMenu(id: string, anchor: HTMLElement): void;
    /** Location label shown in the header (reading-mode "page label"). */
    annotationLabel(annotation: AnnotationJSON): string;
    /** The annotation popup opened for `id`, or closed (undefined). */
    onPopupState(id: string | undefined): void;
}

/* ================================================================ */
/*  Placement (port of the engine's view-popup positioning)           */
/* ================================================================ */

/** A client rectangle (DOMRect satisfies it) in the popup window's coords. */
export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

export interface PopupSide {
    side: "top" | "bottom" | "left" | "right";
    left: number;
    top: number;
}

export function placePopup(
    el: HTMLElement,
    rect: { left: number; top: number; right: number; bottom: number },
    padding = 20,
    preferTop = false,
): PopupSide {
    const win = el.ownerDocument.defaultView!;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const viewW = win.innerWidth;
    const viewH = win.innerHeight;
    const anchorX = rect.left + (rect.right - rect.left) / 2;
    const anchorY = rect.top + (rect.bottom - rect.top) / 2;

    const topForCenter = (): number => {
        let top = anchorY - height / 2;
        if (rect.bottom - rect.top > height) {
            top = Math.min(Math.max(top, rect.top), rect.bottom - height);
        }
        return top;
    };
    // Popup to the side of the rect; squeezed against the window edge it
    // keeps the anchor point just outside its edge instead.
    const leftForSide = (onLeft: boolean): number => {
        if (onLeft) {
            const x = rect.left - width - padding;
            return x < padding ? anchorX - width - padding : x;
        }
        const x = rect.right + padding;
        return x + width > viewW - padding ? anchorX + padding : x;
    };

    let side: PopupSide["side"];
    let top = 0;
    let left = anchorX - width / 2;
    if (left < 0) {
        side = "right";
        left = leftForSide(false);
        top = topForCenter();
    } else if (left + width > viewW) {
        side = "left";
        left = leftForSide(true);
        top = topForCenter();
    } else {
        const fitsTop = rect.top - padding - height > 0;
        const fitsBottom = rect.bottom + height + padding < viewH;
        if (preferTop ? fitsTop : fitsBottom) {
            if (preferTop) {
                top = rect.top - padding - height;
                side = "top";
            } else {
                top = rect.bottom + padding;
                side = "bottom";
            }
        } else if (preferTop ? fitsBottom : fitsTop) {
            if (preferTop) {
                top = rect.bottom + padding;
                side = "bottom";
            } else {
                top = rect.top - padding - height;
                side = "top";
            }
        } else {
            side = rect.left >= (viewW - 0) / 2 ? "left" : "right";
            left = leftForSide(side === "left");
            top = topForCenter();
        }
    }
    if (left + width > viewW - padding) left = viewW - width - padding;
    if (left < padding) left = padding;
    if (top + height > viewH - padding) top = viewH - height - padding;
    if (top < padding) top = padding;
    return { side, left, top };
}

/** Apply a placement: position + the `page-popup-<side>-center` arrow class. */
export function applyPlacement(
    el: HTMLElement,
    placement: PopupSide,
): void {
    el.style.transform = `translate(${Math.round(placement.left)}px, ${Math.round(placement.top)}px)`;
    const cls = `zr-popup-${placement.side}-center`;
    if (!el.classList.contains(cls)) {
        el.classList.remove(
            "zr-popup-top-center",
            "zr-popup-bottom-center",
            "zr-popup-left-center",
            "zr-popup-right-center",
        );
        el.classList.add(cls);
    }
}

/** Type glyph name for an annotation. */
export function typeIconName(type: string): string {
    return type === "underline" || type === "note" || type === "image"
        ? type === "image"
            ? "area"
            : type
        : "highlight";
}

/* ================================================================ */
/*  The popups                                                       */
/* ================================================================ */

export class FloatingUI {
    private selectionEl?: HTMLElement;
    private popupEl?: HTMLElement;
    private popupId?: string;
    private pendingComment?: { id: string; value: string };
    private commentTimer?: number;
    private popupListeners: Array<() => void> = [];

    constructor(private readonly host: FloatingHost) {}

    /** Whether either popup contains `target` (outside-click guard). */
    contains(target: Node): boolean {
        return (
            (!!this.selectionEl && this.selectionEl.contains(target)) ||
            (!!this.popupEl && this.popupEl.contains(target))
        );
    }

    currentPopupId(): string | undefined {
        return this.popupId;
    }

    /* ---------------- Selection popup ---------------- */

    isSelectionOpen(): boolean {
        return !!this.selectionEl && this.selectionEl.style.display !== "none";
    }

    showSelection(rect: Box): void {
        const doc = this.host.doc;
        if (!this.selectionEl) {
            this.selectionEl = this.buildSelection();
            doc.body.append(this.selectionEl);
        }
        this.syncMode();
        this.selectionEl.style.display = "flex";
        applyPlacement(this.selectionEl, placePopup(this.selectionEl, rect));
    }

    hideSelection(): void {
        if (this.selectionEl) this.selectionEl.style.display = "none";
    }

    repositionSelection(rect: Box): void {
        if (!this.isSelectionOpen()) return;
        applyPlacement(this.selectionEl!, placePopup(this.selectionEl!, rect));
    }

    /** Sync the mode toggle's active button with the stored preference. */
    syncMode(): void {
        if (!this.selectionEl) return;
        const mode = this.host.mode();
        this.selectionEl
            .querySelector(".zr-highlight")
            ?.classList.toggle("active", mode === "highlight");
        this.selectionEl
            .querySelector(".zr-underline")
            ?.classList.toggle("active", mode === "underline");
    }

    private buildSelection(): HTMLElement {
        const doc = this.host.doc;
        const el = mkEl(doc, "div", "zr-scope zr-view-popup zr-selection-popup");
        const colors = mkEl(doc, "div", "zr-colors");
        for (const [name, color] of ANNOTATION_COLORS) {
            const button = mkButton(doc, "zr-toolbar-button zr-color-button", name);
            appendSwatchIcon(doc, button, color);
            button.addEventListener("click", () =>
                this.host.createFromSelection(color),
            );
            colors.append(button);
        }
        const toggle = mkEl(doc, "div", "zr-tool-toggle");
        const highlight = mkButton(doc, "zr-highlight", "高亮文本");
        appendTypeIcon(doc, highlight, "highlight");
        const underline = mkButton(doc, "zr-underline", "给文本加下划线");
        appendTypeIcon(doc, underline, "underline");
        highlight.addEventListener("click", () => this.host.setMode("highlight"));
        underline.addEventListener("click", () => this.host.setMode("underline"));
        toggle.append(highlight, underline);
        el.append(colors, toggle);
        return el;
    }

    /* ---------------- Annotation popup ---------------- */

    isPopupOpenFor(id: string): boolean {
        return this.popupId === id && !!this.popupEl && this.popupEl.style.display !== "none";
    }

    isAnyPopupOpen(): boolean {
        return this.popupId !== undefined;
    }

    openAnnotation(id: string, rect: Box, focusComment = false): void {
        const annotation = this.host.getAnnotation(id);
        if (!annotation) return;
        this.hideSelection();
        this.closeAnnotation();
        const doc = this.host.doc;
        const el = mkEl(doc, "div", "zr-scope zr-view-popup zr-annotation-popup");
        this.popupEl = el;
        this.popupId = id;
        this.renderAnnotation(el, annotation);
        doc.body.append(el);
        applyPlacement(el, placePopup(el, rect));
        this.host.onPopupState(id);
        if (focusComment) {
            this.host.win.setTimeout(() => el.querySelector("textarea")?.focus(), 30);
        }
    }

    closeAnnotation(): void {
        if (!this.popupEl) return;
        this.flushComment();
        for (const dispose of this.popupListeners) dispose();
        this.popupListeners = [];
        this.popupEl.remove();
        this.popupEl = undefined;
        this.popupId = undefined;
        this.host.onPopupState(undefined);
    }

    repositionAnnotation(rect: Box): void {
        if (!this.popupEl) return;
        applyPlacement(this.popupEl, placePopup(this.popupEl, rect));
    }

    /**
     * Refresh the open popup after its annotation changed (color, type,
     * tags). Comment edits come from the popup's own editor and are not
     * re-rendered; an in-progress tag edit continues across the refresh.
     */
    refreshAnnotation(): void {
        if (!this.popupEl || !this.popupId) return;
        const annotation = this.host.getAnnotation(this.popupId);
        if (!annotation) {
            this.closeAnnotation();
            return;
        }
        this.flushComment();
        this.renderAnnotation(this.popupEl, annotation);
    }

    /** Comment editor: debounce persistence while typing, flush on close. */
    private flushComment(): void {
        if (this.commentTimer !== undefined) {
            this.host.win.clearTimeout(this.commentTimer);
            this.commentTimer = undefined;
        }
        const pending = this.pendingComment;
        this.pendingComment = undefined;
        if (pending) this.host.updateAnnotation(pending.id, { comment: pending.value });
    }

    private renderAnnotation(
        el: HTMLElement,
        annotation: AnnotationJSON,
    ): void {
        const doc = this.host.doc;
        for (const dispose of this.popupListeners) dispose();
        this.popupListeners = [];

        const oldTextarea = el.querySelector("textarea");
        const hadFocus = !!oldTextarea && doc.activeElement === oldTextarea;
        const wasEditingTags = !!el.querySelector(".zr-tags.is-editing");
        const preview = mkEl(doc, "div", "zr-preview");
        const header = mkEl(doc, "header", "zr-header");
        header.title = `修改于 ${annotation.dateModified ?? ""}`;
        const start = mkEl(doc, "div", "zr-start");
        const iconType =
            annotation.type === "image" ? "area" : annotation.type;
        const icon = mkEl(doc, "div", `zr-icon zr-icon-${iconType}`);
        icon.style.color = annotation.color ?? DEFAULT_ANNOTATION_COLOR;
        appendTypeIcon(doc, icon, typeIconName(annotation.type));
        const page = mkEl(doc, "div", "zr-page");
        const pageTitle = mkEl(doc, "div");
        pageTitle.textContent = "位置";
        const label = mkEl(doc, "div", "zr-label", this.host.annotationLabel(annotation));
        label.title = label.textContent ?? "";
        page.append(pageTitle, label);
        start.append(icon, page);
        const end = mkEl(doc, "div", "zr-end");
        const more = mkButton(doc, "zr-more", "批注菜单");
        appendKebabIcon(doc, more);
        this.listen(more, "click", (event: Event) => {
            event.stopPropagation();
            this.host.openAnnotationMenu(annotation.id, more);
        });
        end.append(more);
        header.append(start, end);

        const comment = mkEl(doc, "div", "zr-comment");
        const editor = mkEl(doc, "div", "zr-editor");
        const textarea = mkEl(doc, "textarea", "zr-content") as HTMLTextAreaElement;
        textarea.placeholder = "添加评论…";
        textarea.value = annotation.comment ?? "";
        textarea.rows = 1;
        this.listen(textarea, "input", () => {
            this.pendingComment = { id: annotation.id, value: textarea.value };
            if (this.commentTimer !== undefined) this.host.win.clearTimeout(this.commentTimer);
            this.commentTimer = this.host.win.setTimeout(() => {
                this.commentTimer = undefined;
                this.flushComment();
            }, 250);
        });
        this.listen(textarea, "blur", () => this.flushComment());
        editor.append(textarea);
        comment.append(editor);

        const tags = createTagsRow(doc, annotation);
        this.listen(tags, "click", () => this.startTagEdit(tags, annotation));

        preview.append(header, comment, tags);
        el.replaceChildren(preview);
        if (hadFocus) textarea.focus();
        if (wasEditingTags) this.startTagEdit(tags, annotation);
    }

    private startTagEdit(button: HTMLElement, annotation: AnnotationJSON): void {
        beginTagEdit(this.host.doc, this.host.win, button, annotation, {
            app: this.host.app,
            tagSuggestions: () => this.host.tagSuggestions(),
            setTags: (id, tags) => this.host.setTags(id, tags),
        });
    }

    private listen(
        target: EventTarget,
        type: string,
        listener: (event: never) => void,
        options?: AddEventListenerOptions,
    ): void {
        const bound = listener as EventListener;
        target.addEventListener(type, bound, options);
        this.popupListeners.push(() => target.removeEventListener(type, bound, options));
    }

    /** Remove both popups (destroy path). */
    dispose(): void {
        this.closeAnnotation();
        this.selectionEl?.remove();
        this.selectionEl = undefined;
    }
}
