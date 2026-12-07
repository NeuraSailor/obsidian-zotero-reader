import {
    AbstractInputSuggest,
    Modal,
    prepareFuzzySearch,
    renderResults,
    setIcon,
    Setting,
    sortSearchResults,
} from "obsidian";

import type { App, SearchResult } from "obsidian";

/** A single tag entry, mirroring Zotero's `{ tag, type? }` shape. */
export interface TagInput {
    tag: string;
    type?: number;
}

interface TagSuggestion {
    name: string;
    match?: SearchResult;
}

/** Options for {@link TagEditModal}. */
export interface TagEditModalOptions {
    /** Human-readable title of the item being edited (shown as a subtitle). */
    itemTitle: string;
    /** The item's current tags. */
    initialTags: TagInput[];
    /** All known tag names, for autocomplete. */
    suggestions: string[];
    /** Called with the final tag list when the user saves. */
    onSave: (tags: TagInput[]) => Promise<void> | void;
}

/**
 * Obsidian-native autocomplete for the tag input. Suggests known tag
 * names, excludes tags already on the item, and offers raw typed text as a
 * create-new option. Also used inline (annotation popup, sidebar cards).
 */
export class TagInputSuggest extends AbstractInputSuggest<TagSuggestion> {
    constructor(
        app: App,
        private readonly inputEl: HTMLInputElement,
        private readonly getAllSuggestions: () => string[],
        private readonly getExisting: () => string[],
        private readonly onChoose: (value: string) => void,
    ) {
        super(app, inputEl);
    }

    getSuggestions(query: string): TagSuggestion[] {
        const raw = query.trim();
        const existing = new Set(
            this.getExisting().map((t) => t.toLowerCase()),
        );
        const candidates = this.getAllSuggestions().filter(
            (name) => !existing.has(name.toLowerCase()),
        );

        let matches: TagSuggestion[];
        if (raw === "") {
            matches = candidates
                .sort((a, b) =>
                    a.localeCompare(b, undefined, {
                        sensitivity: "accent",
                    }),
                )
                .map((name) => ({ name }));
        } else {
            const fuzzySearch = prepareFuzzySearch(raw);
            const ranked: Array<{ name: string; match: SearchResult }> = [];
            for (const name of candidates) {
                const match = fuzzySearch(name);
                if (match) ranked.push({ name, match });
            }
            sortSearchResults(ranked);
            matches = ranked;
        }

        // Offer a "create" entry when the typed text isn't an existing or
        // already-added tag.
        if (
            raw !== "" &&
            !existing.has(raw.toLowerCase()) &&
            !matches.some((m) => m.name.toLowerCase() === raw.toLowerCase())
        ) {
            matches.unshift({ name: raw });
        }

        return matches;
    }

    renderSuggestion(value: TagSuggestion, el: HTMLElement): void {
        el.addClass("zr-tag-suggestion");
        const textEl = el.createSpan("zr-tag-suggestion-text");
        if (value.match) {
            renderResults(textEl, value.name, value.match);
        } else {
            textEl.setText(value.name);
        }
    }

    selectSuggestion(value: TagSuggestion): void {
        this.onChoose(value.name);
        this.inputEl.value = "";
        this.inputEl.focus();
        this.close();
    }

    open(): void {
        super.open();

        // AbstractInputSuggest sizes its popover to the content; constrain it
        // to the input width instead. `suggestEl` is the (undocumented)
        // popover container created by PopoverSuggest.
        const el = (this as unknown as { suggestEl?: HTMLElement }).suggestEl;
        if (el) {
            el.style.width = `${this.inputEl.offsetWidth}px`;
            el.style.maxWidth = `${this.inputEl.offsetWidth}px`;
        }
    }
}

/**
 * Modal for editing the tags of a single annotation. Renders existing tags
 * as removable chips and provides an autocompleting input for adding new
 * tags.
 */
export class TagEditModal extends Modal {
    private tags: TagInput[];
    private readonly options: TagEditModalOptions;

    private chipsEl!: HTMLElement;
    private inputEl!: HTMLInputElement;
    private saving = false;

    constructor(app: App, options: TagEditModalOptions) {
        super(app);
        this.options = options;
        // Clone so we never mutate the caller's array.
        this.tags = options.initialTags.map((t) => ({ ...t }));
        this.modalEl.addClass("zr-modal", "zr-tag-edit-modal");
    }

    onOpen(): void {
        const { contentEl, titleEl } = this;

        titleEl.setText("编辑标签");

        if (this.options.itemTitle) {
            contentEl.createDiv({
                cls: "zr-tag-edit-subtitle",
                text: this.options.itemTitle,
            });
        }

        this.chipsEl = contentEl.createDiv({ cls: "zr-tag-edit-chips" });

        const inputRow = contentEl.createDiv({ cls: "zr-tag-edit-row" });
        this.inputEl = inputRow.createEl("input", {
            cls: "zr-tag-edit-input",
            type: "text",
            placeholder: "输入标签并按回车…",
        });

        const suggest = new TagInputSuggest(
            this.app,
            this.inputEl,
            () => this.options.suggestions,
            () => this.tags.map((t) => t.tag),
            (value) => this.addTag(value),
        );

        this.inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                this.addTagFromInput();
            } else if (
                e.key === "Backspace" &&
                this.inputEl.value === "" &&
                this.tags.length > 0
            ) {
                // Quick-delete the last chip when input is empty.
                this.tags.pop();
                this.renderChips();
            }
        });

        new Setting(contentEl)
            .addButton((btn) =>
                btn.setButtonText("取消").onClick(() => this.close()),
            )
            .addButton((btn) =>
                btn
                    .setButtonText("保存")
                    .setCta()
                    .onClick(() => void this.save()),
            );

        this.renderChips();
        // Put the caret in the input, but keep the suggestion list closed
        // until the user types (the suggest opens itself on focus).
        window.setTimeout(() => {
            this.inputEl.focus();
            suggest.close();
        }, 0);
    }

    onClose(): void {
        this.contentEl.empty();
    }

    private addTag(name: string): void {
        const trimmed = name.trim();
        if (!trimmed) return;
        // Case-sensitive dedupe to match Zotero semantics.
        if (!this.tags.some((t) => t.tag === trimmed)) {
            this.tags.push({ tag: trimmed });
            this.renderChips();
        }
    }

    private addTagFromInput(): void {
        this.addTag(this.inputEl.value);
        this.inputEl.value = "";
    }

    private renderChips(): void {
        this.chipsEl.empty();

        if (this.tags.length === 0) {
            this.chipsEl.createDiv({
                cls: "zr-tag-edit-empty",
                text: "暂无标签",
            });
            return;
        }

        for (const entry of this.tags) {
            const chip = this.chipsEl.createDiv({
                cls: "zr-tag-edit-chip",
            });

            chip.createSpan({
                cls: "zr-tag-edit-chip-label",
                text: entry.tag,
            });
            const remove = chip.createSpan({
                cls: "zr-tag-edit-chip-remove",
            });
            setIcon(remove, "x");
            remove.setAttribute("aria-label", `移除标签 ${entry.tag}`);
            remove.addEventListener("click", () => {
                this.tags = this.tags.filter((t) => t !== entry);
                this.renderChips();
            });
        }
    }

    private async save(): Promise<void> {
        if (this.saving) return;
        this.saving = true;

        // Commit any text still sitting in the input.
        this.addTagFromInput();

        try {
            await this.options.onSave(this.tags);
            this.close();
        } finally {
            this.saving = false;
        }
    }
}
