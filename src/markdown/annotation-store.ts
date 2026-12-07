/**
 * Per-file annotation store for native Markdown annotations — the single
 * owner of a note's annotations and of everything resolved about them.
 *
 * Anchors are resolved as Obsidian renders sections (see `anchor.ts`): each
 * rendered section becomes a {@linkcode SectionRecord} with the canonical
 * offsets and blocks resolved inside it. A record outlives its section's
 * detach — Obsidian re-attaches the very same nodes, so the record's text
 * units and blocks stay valid. Resolved spans are kept as offsets, never as
 * Range objects: taking a section out of the DOM collapses every live
 * Range inside it, for good. Nothing here polls, repairs or expires.
 *
 * One annotation may be resolved in several records at once (the same
 * note open in two panes renders two independent section trees).
 */

import type { AnnotationJSON } from "types/zotero-reader";
import {
    canonicalUnits,
    findBlock,
    flattenWhitespace,
    isBlockAnchorPosition,
    isTextQuotePosition,
    locateFragment,
    sortIndexFor,
} from "./anchor";
import type { FlatText, TextUnit } from "./anchor";

/** A text fragment resolved inside one section. */
export interface ResolvedPart {
    /** Index of the fragment in `position.fragments`. */
    index: number;
    /** Canonical offsets of the span inside the section. */
    start: number;
    end: number;
    /** Line box height in client px, measured once the section is attached. */
    lineHeight?: number;
}

/** One rendered reading-mode section, with everything resolved inside it. */
export interface SectionRecord {
    el: HTMLElement;
    path: string;
    lineStart: number;
    lineEnd: number;
    /** The view that rendered it: one view shows each anchor once. */
    owner: unknown;
    units: TextUnit[];
    text: string;
    /** `text` without whitespace, computed on first use (quote matching). */
    flat?: FlatText;
    /** annotation id → its resolved fragments in this section. */
    parts: Map<string, ResolvedPart[]>;
    /** annotation id → the block a note / area anchors to. */
    blocks: Map<string, HTMLElement>;
}

/** Build the record for a freshly (re)rendered section. */
export function createSectionRecord(
    el: HTMLElement,
    path: string,
    lineStart: number,
    lineEnd: number,
    owner: unknown,
): SectionRecord {
    const units = canonicalUnits(el);
    return {
        el,
        path,
        lineStart,
        lineEnd,
        owner,
        units,
        text: units.map((unit) => unit.text).join(""),
        parts: new Map(),
        blocks: new Map(),
    };
}

/** Sidecar persistence, injected (the plugin passes the `.zf.json` manager). */
export interface SidecarIO {
    load(): Promise<AnnotationJSON[]>;
    save(annotations: AnnotationJSON[]): Promise<void>;
}

/** A fragment whose offsets its creator already measured. */
export interface KnownPart {
    index: number;
    start: number;
    end: number;
}

const SAVE_DELAY_MS = 400;
/** Re-resolution bursts (a re-render touches every section) notify once. */
const NOTIFY_DELAY_MS = 60;
/** Coverage a match needs to settle an anchor where no line hint points. */
const STRONG_COVERAGE = 0.9;

const partKey = (id: string, index: number): string => `${id}|${index}`;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Whether `flat` and `needle` share a run of characters — a cheap yes/no
 * before the costly fuzzy match, which only a passage that kept most of
 * the quote can pass.
 */
function sharesRun(flat: string, needle: string): boolean {
    const size = needle.length < 20 ? 3 : 6;
    if (needle.length < size) return true;
    for (let i = 0; i + size <= needle.length; i++) {
        if (flat.includes(needle.slice(i, i + size))) return true;
    }
    return false;
}

function fragmentCount(ann: AnnotationJSON | undefined): number {
    return isTextQuotePosition(ann?.position)
        ? Math.max(1, ann.position.fragments.length)
        : 1;
}

/** Whether an annotation is positioned on a page, as the PDF reader writes them. */
function isPagePosition(position: unknown): boolean {
    return (
        !!position &&
        typeof (position as { pageIndex?: unknown }).pageIndex === "number"
    );
}

/** Source line of an annotation's first anchor (-1 when unknown). */
export function hintLine(ann: AnnotationJSON): number {
    const pos = ann.position;
    if (isTextQuotePosition(pos)) return pos.fragments[0]?.line ?? -1;
    if (isBlockAnchorPosition(pos)) return pos.line;
    return -1;
}

const containsLine = (rec: SectionRecord, line: number): boolean =>
    line >= rec.lineStart && line <= rec.lineEnd;

export class AnnotationStore {
    readonly path: string;

    private readonly annotations = new Map<string, AnnotationJSON>();
    /**
     * Annotations in the sidecar that belong to another reader — a PDF next
     * to the note shares its name and its sidecar. They are neither shown
     * nor changed here, only written back as they came.
     */
    private readonly foreign: AnnotationJSON[] = [];
    /** Every section record seen for this file, attached or not. */
    private readonly records = new Set<SectionRecord>();
    /** `id|fragment` → the records currently resolving that fragment. */
    private readonly partHosts = new Map<string, Set<SectionRecord>>();
    private readonly blockHosts = new Map<string, Set<SectionRecord>>();
    private readonly listeners = new Set<() => void>();
    private readonly io: SidecarIO;
    private readonly win: Window;
    private saveTimer: number | undefined;
    private notifyTimer: number | undefined;
    private dirty = false;

    private constructor(path: string, io: SidecarIO, win: Window) {
        this.path = path;
        this.io = io;
        this.win = win;
    }

    static async open(
        path: string,
        io: SidecarIO,
        win: Window,
    ): Promise<AnnotationStore> {
        const store = new AnnotationStore(path, io, win);
        let loaded: AnnotationJSON[] = [];
        try {
            loaded = await io.load();
        } catch (error) {
            console.warn("[ZR] 无法加载批注", path, error);
        }
        let dropped = 0;
        for (const ann of loaded) {
            if (!ann?.id) continue;
            const pos = ann.position;
            if (isTextQuotePosition(pos) || isBlockAnchorPosition(pos)) {
                ann.tags ??= [];
                store.annotations.set(ann.id, ann);
            } else if (isPagePosition(pos)) {
                store.foreign.push(ann);
            } else {
                // Anchored to DOM elements by earlier versions, or not at
                // all: not carried over.
                dropped++;
            }
        }
        // Drop them from the file now, not at the first edit.
        if (dropped > 0) await io.save([...store.unsorted(), ...store.foreign]);
        return store;
    }

    /* ================================================================ */
    /*  Queries                                                          */
    /* ================================================================ */

    get(id: string): AnnotationJSON | undefined {
        return this.annotations.get(id);
    }

    /** Whether the annotation's anchor resolves in at least one rendered section. */
    isLocated(id: string): boolean {
        if ((this.blockHosts.get(id)?.size ?? 0) > 0) return true;
        const count = fragmentCount(this.annotations.get(id));
        if (count === 0) return false;
        for (let i = 0; i < count; i++) {
            if ((this.partHosts.get(partKey(id, i))?.size ?? 0) === 0) return false;
        }
        return true;
    }

    /** All records (attached or not). */
    knownRecords(): ReadonlySet<SectionRecord> {
        return this.records;
    }

    /**
     * Source line of the section showing an annotation — where a click in
     * the sidebar has to jump. An anchor resolved outside the section its
     * line hint names is shown where it resolved; without any resolution
     * this is the hint.
     */
    displayLine(id: string): number {
        const ann = this.annotations.get(id);
        if (!ann) return -1;
        let line = -1;
        const take = (hosts: Set<SectionRecord> | undefined): void => {
            for (const rec of hosts ?? []) {
                if (rec.lineStart >= 0 && (line < 0 || rec.lineStart < line)) {
                    line = rec.lineStart;
                }
            }
        };
        const count = fragmentCount(ann);
        for (let i = 0; i < count; i++) take(this.partHosts.get(partKey(id, i)));
        take(this.blockHosts.get(id));
        return line >= 0 ? line : hintLine(ann);
    }

    /** Annotations in document order: source line, then section offset. */
    list(): AnnotationJSON[] {
        return [...this.annotations.values()].sort((a, b) => {
            const key = compareText(this.orderKey(a), this.orderKey(b));
            return key !== 0
                ? key
                : compareText(a.dateCreated ?? "", b.dateCreated ?? "");
        });
    }

    /** Document-order key; anchors not yet located sort after everything. */
    private orderKey(ann: AnnotationJSON): string {
        const line = this.displayLine(ann.id);
        if (line < 0 || !this.isLocated(ann.id)) {
            return `Z|${ann.dateCreated ?? ""}`;
        }
        const pos = ann.position;
        const offset = isTextQuotePosition(pos)
            ? (pos.fragments[0]?.offset ?? 0)
            : 0;
        return sortIndexFor(line, offset);
    }

    private unsorted(): AnnotationJSON[] {
        return [...this.annotations.values()];
    }

    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private notify(): void {
        for (const listener of this.listeners) listener();
    }

    private scheduleNotify(): void {
        if (this.notifyTimer !== undefined) this.win.clearTimeout(this.notifyTimer);
        this.notifyTimer = this.win.setTimeout(() => {
            this.notifyTimer = undefined;
            this.notify();
        }, NOTIFY_DELAY_MS);
    }

    /** Something not persisted in the sidecar changed (e.g. an area image). */
    touch(): void {
        this.notify();
    }

    /* ================================================================ */
    /*  Mutations                                                        */
    /* ================================================================ */

    /**
     * Add an annotation. `known` is used when the creator already measured
     * the fragment offsets (a fresh selection): they are attached directly,
     * without a quote search. Returns whether the anchor resolved.
     */
    add(
        ann: AnnotationJSON,
        known?: ReadonlyMap<SectionRecord, readonly KnownPart[]>,
    ): boolean {
        this.annotations.set(ann.id, ann);
        if (known && isTextQuotePosition(ann.position)) {
            for (const [rec, parts] of known) this.attachKnown(ann, rec, parts);
        }
        // Another pane showing the same sections, and anything the known
        // offsets did not cover. The hinted section goes first, so that a
        // verbatim match elsewhere never gets to show a new annotation.
        const hinted = (rec: SectionRecord): boolean => containsLine(rec, hintLine(ann));
        for (const rec of this.records) if (hinted(rec)) this.tryResolveIn(ann, rec);
        for (const rec of this.records) this.tryResolveIn(ann, rec);
        this.refreshIndex(ann);
        this.scheduleSave();
        this.notify();
        return this.isLocated(ann.id);
    }

    private attachKnown(
        ann: AnnotationJSON,
        rec: SectionRecord,
        parts: readonly KnownPart[],
    ): void {
        if (!isTextQuotePosition(ann.position)) return;
        for (const { index, start, end } of parts) {
            const frag = ann.position.fragments[index];
            if (!frag) continue;
            frag.line = rec.lineStart;
            frag.offset = start;
            rec.parts.set(ann.id, [
                ...(rec.parts.get(ann.id) ?? []),
                { index, start, end },
            ]);
            this.addHost(this.partHosts, partKey(ann.id, index), rec);
        }
    }

    private addHost(
        hosts: Map<string, Set<SectionRecord>>,
        key: string,
        rec: SectionRecord,
    ): void {
        let set = hosts.get(key);
        if (!set) {
            set = new Set();
            hosts.set(key, set);
        }
        set.add(rec);
    }

    /**
     * Apply a patch and persist (color / comment / tags / type / position).
     * `host` is the section a moved note or area now lives in.
     */
    update(
        id: string,
        patch: Partial<AnnotationJSON>,
        host?: SectionRecord,
    ): void {
        const ann = this.annotations.get(id);
        if (!ann) return;
        Object.assign(ann, patch);
        ann.dateModified = new Date().toISOString();
        if ("position" in patch) {
            this.dropResolved(id);
            if (host) this.tryResolveIn(ann, host);
            if (!this.isLocated(id)) {
                for (const rec of this.records) this.tryResolveIn(ann, rec);
            }
        }
        this.refreshIndex(ann);
        this.scheduleSave();
        this.notify();
    }

    remove(ids: readonly string[]): void {
        if (ids.length === 0) return;
        for (const id of ids) {
            this.annotations.delete(id);
            this.dropResolved(id);
        }
        this.scheduleSave();
        this.notify();
    }

    /** Keep the persisted order key in step with the anchor's line hint. */
    private refreshIndex(ann: AnnotationJSON): void {
        const pos = ann.position;
        if (isTextQuotePosition(pos)) {
            const first = pos.fragments[0];
            if (first && first.line >= 0) {
                ann.sortIndex = sortIndexFor(first.line, first.offset);
            }
        } else if (isBlockAnchorPosition(pos) && pos.line >= 0) {
            ann.sortIndex = sortIndexFor(pos.line, 0);
        }
    }

    /* ================================================================ */
    /*  Resolution                                                       */
    /* ================================================================ */

    /**
     * A section was (re)rendered: whatever resolved into the record of the
     * same element is released, then every annotation gets a chance to
     * resolve into the fresh one. Listeners hear of it whether something
     * got resolved or only lost — an annotation whose text was deleted
     * turns "unlocated" here, and the sidebar shows that.
     */
    adopt(rec: SectionRecord): void {
        let touched = false;
        for (const old of this.records) {
            if (old.el === rec.el) {
                touched = this.release(old);
                this.records.delete(old);
                break;
            }
        }
        this.records.add(rec);

        for (const ann of this.annotations.values()) {
            if (this.tryResolveIn(ann, rec)) touched = true;
        }
        if (touched) this.scheduleNotify();
    }

    /**
     * The section behind a live record moved to `lineStart` (lines were
     * inserted or deleted above it). Its content did not change — that is
     * why the renderer kept the element —, so its resolutions stand and
     * only their line hints move with it. Absolute values make this safe
     * to repeat when a second pane reports the same move.
     */
    shiftLines(rec: SectionRecord, lineStart: number): void {
        if (lineStart === rec.lineStart) return;
        rec.lineStart = lineStart;
        let touched = false;
        for (const id of new Set([...rec.parts.keys(), ...rec.blocks.keys()])) {
            const ann = this.annotations.get(id);
            if (!ann) continue;
            const pos = ann.position;
            if (isTextQuotePosition(pos)) {
                for (const part of rec.parts.get(id) ?? []) {
                    const frag = pos.fragments[part.index];
                    if (frag && frag.line >= 0) frag.line = lineStart;
                }
            } else if (isBlockAnchorPosition(pos) && pos.line >= 0) {
                pos.line = lineStart;
            }
            this.refreshIndex(ann);
            this.scheduleSave();
            touched = true;
        }
        if (touched) this.scheduleNotify();
    }

    /**
     * Every section of `owner` has rendered, so every anchor has had its
     * chance to resolve where its line hint points. Called once per render.
     *
     * An anchor shown by a verbatim match elsewhere all the same was moved
     * under it — lines were inserted above while its own section changed,
     * so the renderer gave it a new element. Its hint follows the section
     * that shows it now. While a view is still rendering this must not
     * happen: the hinted section may simply not be rendered yet, and a
     * guess must not steal the anchor.
     *
     * What is still unlocated gets one careful second chance, nearest to
     * its hint first: its text may have been edited in the same change
     * that moved it (an edit that was undone, for one). Only a strong
     * match — nearly all of the quote, or a block that still contains the
     * other — settles it without a hint; a merely similar passage does not.
     */
    confirmHints(owner: unknown): void {
        let changed = false;
        for (const ann of this.annotations.values()) {
            const pos = ann.position;
            let moved = false;
            if (isTextQuotePosition(pos)) {
                pos.fragments.forEach((frag, index) => {
                    for (const rec of this.partHosts.get(partKey(ann.id, index)) ?? []) {
                        if (rec.owner === owner && !containsLine(rec, frag.line)) {
                            frag.line = rec.lineStart;
                            moved = true;
                        }
                    }
                });
            } else if (isBlockAnchorPosition(pos)) {
                for (const rec of this.blockHosts.get(ann.id) ?? []) {
                    if (rec.owner === owner && !containsLine(rec, pos.line)) {
                        pos.line = rec.lineStart;
                        moved = true;
                    }
                }
            }
            if (moved) {
                this.refreshIndex(ann);
                changed = true;
            }
        }

        const records = [...this.records].filter((rec) => rec.owner === owner);
        for (const ann of this.annotations.values()) {
            if (this.isLocated(ann.id)) continue;
            const pos = ann.position;
            const hint = hintLine(ann);
            const order = [...records].sort(
                (a, b) =>
                    Math.abs(a.lineStart - hint) - Math.abs(b.lineStart - hint) ||
                    a.lineStart - b.lineStart,
            );
            let settled = false;
            if (isTextQuotePosition(pos)) {
                pos.fragments.forEach((frag, index) => {
                    if (!frag || this.partHosts.get(partKey(ann.id, index))?.size) return;
                    const needle = frag.text.replace(/\s+/g, "");
                    for (const rec of order) {
                        // A passage that kept the quote shares a run with it.
                        if (!sharesRun(this.flatOf(rec).flat, needle)) continue;
                        if (this.resolveFragment(ann, index, rec, true, true)) {
                            settled = true;
                            break;
                        }
                    }
                });
            } else if (isBlockAnchorPosition(pos) && !this.blockHosts.get(ann.id)?.size) {
                for (const rec of order) {
                    if (this.resolveBlock(ann, rec, true, true)) {
                        settled = true;
                        break;
                    }
                }
            }
            if (settled) {
                this.refreshIndex(ann);
                changed = true;
            }
        }
        if (changed) {
            this.scheduleSave();
            this.scheduleNotify();
        }
    }

    /**
     * The section behind a record is gone for good (its element was
     * replaced by a re-render, or its view closed): forget its resolutions.
     */
    drop(rec: SectionRecord): void {
        const touched = this.release(rec);
        this.records.delete(rec);
        if (touched) this.scheduleNotify();
    }

    /** Release every resolution hosted by a record; whether there were any. */
    private release(rec: SectionRecord): boolean {
        const hosted = rec.parts.size > 0 || rec.blocks.size > 0;
        for (const id of new Set([...rec.parts.keys(), ...rec.blocks.keys()])) {
            this.releaseIn(id, rec);
        }
        return hosted;
    }

    /** Release one annotation's resolutions inside one record. */
    private releaseIn(id: string, rec: SectionRecord): void {
        const count = fragmentCount(this.annotations.get(id));
        for (let i = 0; i < count; i++) this.releaseFragment(id, i, rec);
        const hosts = this.blockHosts.get(id);
        if (hosts) {
            hosts.delete(rec);
            if (hosts.size === 0) this.blockHosts.delete(id);
        }
        rec.blocks.delete(id);
    }

    private releaseFragment(id: string, index: number, rec: SectionRecord): void {
        const key = partKey(id, index);
        const hosts = this.partHosts.get(key);
        if (hosts) {
            hosts.delete(rec);
            if (hosts.size === 0) this.partHosts.delete(key);
        }
        const parts = rec.parts.get(id);
        if (!parts) return;
        const kept = parts.filter((part) => part.index !== index);
        if (kept.length === 0) rec.parts.delete(id);
        else rec.parts.set(id, kept);
    }

    /** Forget every resolution of one annotation, in all its records. */
    private dropResolved(id: string): void {
        const count = fragmentCount(this.annotations.get(id));
        for (let i = 0; i < count; i++) {
            const key = partKey(id, i);
            for (const host of [...(this.partHosts.get(key) ?? [])]) {
                this.releaseFragment(id, i, host);
            }
        }
        for (const host of [...(this.blockHosts.get(id) ?? [])]) {
            this.releaseIn(id, host);
        }
    }

    /**
     * Try to resolve one annotation inside one record.
     *
     * Anything inexact — a quote whose text was edited, a paragraph whose
     * wording changed under a note — is only allowed where the anchor's own
     * line hint points, this section. Elsewhere the text has to match
     * verbatim, so a similar passage nearby (a sibling list item, a
     * paragraph that differs by a number) is never mistaken for it.
     *
     * A verbatim match elsewhere is only a guess, and one view shows an
     * anchor once: the same wording in a second section is skipped. When
     * the hinted section renders later its match wins and the guess is
     * released. Another pane may draw its own (it has its own sections).
     */
    private tryResolveIn(ann: AnnotationJSON, rec: SectionRecord): boolean {
        const pos = ann.position;
        let changed = false;
        if (isTextQuotePosition(pos)) {
            pos.fragments.forEach((frag, index) => {
                if (this.partHosts.get(partKey(ann.id, index))?.has(rec)) return;
                const pointed = containsLine(rec, frag.line);
                if (!pointed && this.shownByView(this.partHosts.get(partKey(ann.id, index)), rec)) {
                    return;
                }
                if (this.resolveFragment(ann, index, rec, pointed)) {
                    changed = true;
                }
            });
        } else if (isBlockAnchorPosition(pos)) {
            if (this.blockHosts.get(ann.id)?.has(rec)) return false;
            const pointed = containsLine(rec, pos.line);
            if (!pointed && this.shownByView(this.blockHosts.get(ann.id), rec)) return false;
            changed = this.resolveBlock(ann, rec, pointed);
        }
        if (changed) {
            this.refreshIndex(ann);
            this.scheduleSave();
        }
        return changed;
    }

    /** Whether another section of the same view already shows the anchor. */
    private shownByView(hosts: Set<SectionRecord> | undefined, rec: SectionRecord): boolean {
        for (const host of hosts ?? []) {
            if (host !== rec && host.owner === rec.owner) return true;
        }
        return false;
    }

    private flatOf(rec: SectionRecord): FlatText {
        rec.flat ??= flattenWhitespace(rec.text);
        return rec.flat;
    }

    /**
     * Resolve one fragment inside one record (no eligibility checks).
     * Returns whether something new was resolved. A `strong` match is one
     * that kept nearly all of the quote: good enough to settle the anchor
     * where no line hint points (see {@linkcode AnnotationStore.confirmHints}).
     */
    private resolveFragment(
        ann: AnnotationJSON,
        index: number,
        rec: SectionRecord,
        fuzzy: boolean,
        strong = false,
    ): boolean {
        const pos = ann.position;
        if (!isTextQuotePosition(pos)) return false;
        const frag = pos.fragments[index];
        if (!frag) return false;
        const match = locateFragment(
            rec.text,
            frag,
            fuzzy,
            this.flatOf(rec),
            strong ? STRONG_COVERAGE : undefined,
        );
        if (!match) return false;
        // A selection's fragments follow each other: nothing may land
        // before an earlier fragment, or after a later one, in the same
        // section.
        const siblings = rec.parts.get(ann.id) ?? [];
        const crossing = siblings.some(
            (part) =>
                (part.index < index && part.end > match.start) ||
                (part.index > index && part.start < match.end),
        );
        if (crossing) return false;

        // A match where the hint points wins over guesses made elsewhere.
        // Only such a match, an unknown hint or a strong one moves the hint:
        // while the view renders, a guess must not claim the anchor before
        // the hinted section has had its turn.
        const hint = frag.line;
        const pointed = containsLine(rec, hint);
        if (match.repaired) {
            frag.text = rec.text.slice(match.start, match.end);
            // The sidebar shows what is on the page now.
            ann.text = pos.fragments.map((piece) => piece.text).join("\n");
        }
        if (pointed || hint < 0 || strong) frag.line = rec.lineStart;
        frag.offset = match.start;
        rec.parts.set(ann.id, [
            ...siblings,
            { index, start: match.start, end: match.end },
        ]);
        this.addHost(this.partHosts, partKey(ann.id, index), rec);
        if (pointed) {
            for (const host of [...(this.partHosts.get(partKey(ann.id, index)) ?? [])]) {
                if (
                    host !== rec &&
                    host.owner === rec.owner &&
                    !containsLine(host, hint)
                ) {
                    this.releaseFragment(ann.id, index, host);
                }
            }
        }
        return true;
    }

    /** Resolve a note / area's block inside one record (no eligibility checks). */
    private resolveBlock(
        ann: AnnotationJSON,
        rec: SectionRecord,
        fuzzy: boolean,
        strong = false,
    ): boolean {
        const pos = ann.position;
        if (!isBlockAnchorPosition(pos)) return false;
        const block = findBlock(rec.el, pos.block, fuzzy, strong ? 0.9 : 0);
        if (!block) return false;
        const hint = pos.line;
        const pointed = containsLine(rec, hint);
        if (pointed || hint < 0 || strong) pos.line = rec.lineStart;
        rec.blocks.set(ann.id, block);
        this.addHost(this.blockHosts, ann.id, rec);
        if (pointed) {
            for (const host of [...(this.blockHosts.get(ann.id) ?? [])]) {
                if (
                    host !== rec &&
                    host.owner === rec.owner &&
                    !containsLine(host, hint)
                ) {
                    this.releaseIn(ann.id, host);
                }
            }
        }
        return true;
    }

    /* ================================================================ */
    /*  Persistence                                                      */
    /* ================================================================ */

    private scheduleSave(): void {
        this.dirty = true;
        if (this.saveTimer !== undefined) this.win.clearTimeout(this.saveTimer);
        this.saveTimer = this.win.setTimeout(() => {
            this.saveTimer = undefined;
            void this.flush();
        }, SAVE_DELAY_MS);
    }

    /** Write pending changes now (unload path). */
    async flush(): Promise<void> {
        if (this.saveTimer !== undefined) {
            this.win.clearTimeout(this.saveTimer);
            this.saveTimer = undefined;
        }
        if (!this.dirty) return;
        this.dirty = false;
        try {
            await this.io.save([...this.unsorted(), ...this.foreign]);
        } catch (error) {
            console.error("[ZR] 无法保存批注", this.path, error);
        }
    }

    dispose(): void {
        if (this.notifyTimer !== undefined) this.win.clearTimeout(this.notifyTimer);
        void this.flush();
        this.listeners.clear();
    }
}
