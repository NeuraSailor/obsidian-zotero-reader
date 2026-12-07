/**
 * The tags row of an annotation (popup and sidebar card alike), restating
 * the engine's `.preview .tags`: a button listing the tags as
 * comma-separated colored names, or the blue "Add tags…" prompt when there
 * are none. Clicking it turns the row into an inline input with Obsidian's
 * autocomplete; Enter or "," adds, Backspace on an empty input removes the
 * last tag, blur or Escape ends editing.
 */

import { TagInputSuggest } from "ui/modals/tag-edit";

import type { App } from "obsidian";
import type { AnnotationJSON } from "types/zotero-reader";
import { mkButton, mkEl } from "./annotation-shared";

export interface TagRowHost {
    readonly app: App;
    /** Known tag names for autocomplete. */
    tagSuggestions(): string[];
    /** Persist the annotation's new tag list. */
    setTags(id: string, tags: Array<{ name: string; color?: string }>): void;
}

/** Build the tags row for `annotation`. */
export function createTagsRow(doc: Document, annotation: AnnotationJSON): HTMLButtonElement {
    const button = mkButton(doc, "zr-tags", "管理标签");
    button.dataset.annotationId = annotation.id;
    renderTags(doc, button, annotation);
    return button;
}

/** Re-render a row's contents from its annotation (keeps an open editor). */
export function renderTags(
    doc: Document,
    button: HTMLElement,
    annotation: AnnotationJSON,
): void {
    const editing = button.classList.contains("is-editing");
    const input = editing ? button.querySelector("input") : null;
    button.replaceChildren();
    const tags = annotation.tags ?? [];
    if (tags.length === 0) {
        button.append(mkEl(doc, "span", "zr-tags-placeholder", "添加标签…"));
    } else {
        for (const tag of tags) {
            const el = mkEl(doc, "span", "zr-tag", tag.name);
            if (tag.color) el.style.color = tag.color;
            button.append(el);
        }
    }
    if (input) button.append(input);
}

/**
 * Start inline editing on a tags row. Returns false when the row is
 * already being edited.
 */
export function beginTagEdit(
    doc: Document,
    win: Window,
    button: HTMLElement,
    annotation: AnnotationJSON,
    host: TagRowHost,
): boolean {
    if (button.classList.contains("is-editing")) return false;
    button.classList.add("is-editing");
    const input = mkEl(doc, "input", "zr-tag-input") as HTMLInputElement;
    input.placeholder = "输入标签…";
    button.append(input);

    const add = (name: string): void => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const tags = annotation.tags ?? [];
        if (tags.some((tag) => tag.name === trimmed)) {
            input.value = "";
            return;
        }
        host.setTags(annotation.id, [...tags, { name: trimmed }]);
        renderTags(doc, button, annotation);
        input.value = "";
    };
    const suggest = new TagInputSuggest(
        host.app,
        input,
        () => host.tagSuggestions(),
        () => (annotation.tags ?? []).map((tag) => tag.name),
        add,
    );
    input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            add(input.value);
        } else if (
            event.key === "Backspace" &&
            input.value === "" &&
            (annotation.tags ?? []).length > 0
        ) {
            host.setTags(annotation.id, (annotation.tags ?? []).slice(0, -1));
            renderTags(doc, button, annotation);
        } else if (event.key === "Escape") {
            input.blur();
        }
    });
    input.addEventListener("blur", () => {
        // The suggestion popover's mousedown lands after this blur.
        win.setTimeout(() => {
            if (doc.activeElement === input) return;
            suggest.close();
            button.classList.remove("is-editing");
            if (button.isConnected) renderTags(doc, button, annotation);
        }, 150);
    });
    input.focus();
    return true;
}
