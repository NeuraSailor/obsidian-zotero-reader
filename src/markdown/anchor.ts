/**
 * Anchoring library for native Markdown annotations.
 *
 * Obsidian's reading mode is a lazily mounted window over the document:
 * every source section is rendered into its own `div.el-*`, handed to the
 * markdown post-processors together with its source line range, and later
 * detached / re-attached as it leaves and re-enters the viewport. An anchor
 * therefore never points at the DOM. It names a piece of *content*:
 *
 * - text annotations: `{ line hint, canonical text, offset }` per section
 *   ({@linkcode TextQuoteFragment});
 * - notes / areas: a block signature plus fractions of that block's box
 *   ({@linkcode BlockAnchorPosition}).
 *
 * Both are resolved the moment their section renders (post-processor), by
 * searching the section's canonical text. A section that is not rendered
 * simply has no resolved anchor yet — there is no failure state, no repair
 * loop, nothing to poll.
 *
 * Canonical text is math-aware: every math container collapses to one unit
 * of TeX source, so anchors read identically before and after MathJax
 * typesets.
 */

import type {
    BlockAnchorPosition,
    TextQuoteFragment,
    TextQuotePosition,
} from "types/zotero-reader";

export function isTextQuotePosition(
    position: unknown,
): position is TextQuotePosition {
    return (
        !!position &&
        typeof position === "object" &&
        (position as { type?: unknown }).type === "TextQuote"
    );
}

export function isBlockAnchorPosition(
    position: unknown,
): position is BlockAnchorPosition {
    return (
        !!position &&
        typeof position === "object" &&
        (position as { type?: unknown }).type === "BlockAnchor"
    );
}

/** Zotero's annotation palette (reader/src/common/defines.js, AGPL-3.0). */
export const ANNOTATION_COLORS: ReadonlyArray<readonly [string, string]> = [
    ["黄色", "#ffd400"],
    ["红色", "#ff6666"],
    ["绿色", "#5fb236"],
    ["蓝色", "#2ea8e5"],
    ["紫色", "#a28ae5"],
    ["洋红", "#e56eee"],
    ["橙色", "#f19837"],
    ["灰色", "#aaaaaa"],
];

export const DEFAULT_ANNOTATION_COLOR = "#ffd400";

/** Document-order key: source line, then offset inside the section. */
export function sortIndexFor(line: number, offset: number): string {
    return `${String(Math.max(0, line)).padStart(6, "0")}|${String(
        Math.max(0, Math.round(offset)),
    ).padStart(6, "0")}`;
}

/** Zotero-style 8-character uppercase-hex object key. */
export function generateObjectKey(): string {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
}

/* ================================================================ */
/*  Math-aware canonical text                                        */
/* ================================================================ */

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);

function isMathEl(el: Element): boolean {
    return (
        el.tagName === "MJX-CONTAINER" ||
        el.classList.contains("math") ||
        el.classList.contains("math-inline") ||
        el.classList.contains("math-block")
    );
}

/**
 * One canonical text unit for a math container: its TeX source wrapped in
 * `$`/`$$` — identical whether MathJax has typeset (TeX lives in the
 * assistive MathML annotation) or not (raw TeX text in the `.math` span).
 */
function mathUnitText(el: Element): string {
    const annotation = el.querySelector(
        'annotation[encoding="application/x-tex"]',
    );
    let tex =
        annotation?.textContent ??
        el.getAttribute("data-tex") ??
        el.textContent ??
        "";
    tex = tex.trim().replace(/^\$\$?/, "").replace(/\$\$?$/, "");
    const display =
        el.getAttribute("display") === "true" ||
        el.classList.contains("math-block");
    return display ? `$$${tex}$$` : `$${tex}$`;
}

/** textContent with every math container normalized to one TeX unit. */
export function canonicalTextOf(el: Element): string {
    const walk = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? "";
        if (node.nodeType !== Node.ELEMENT_NODE) return "";
        const child = node as Element;
        if (SKIP_TAGS.has(child.tagName)) return "";
        if (isMathEl(child)) return mathUnitText(child);
        let out = "";
        for (const c of Array.from(child.childNodes)) out += walk(c);
        return out;
    };
    return walk(el);
}

/** One addressable text unit: a text node, or a whole math container. */
export interface TextUnit {
    node: Node;
    text: string;
    start: number;
    math: boolean;
}

/** The canonical text units of `root`, in document order. */
export function canonicalUnits(root: Element): TextUnit[] {
    const units: TextUnit[] = [];
    let pos = 0;
    const walk = (node: Node): void => {
        if (node.nodeType === Node.TEXT_NODE) {
            const text = node.nodeValue ?? "";
            if (text) {
                units.push({ node, text, start: pos, math: false });
                pos += text.length;
            }
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as Element;
        if (SKIP_TAGS.has(el.tagName)) return;
        if (isMathEl(el)) {
            const text = mathUnitText(el);
            units.push({ node: el, text, start: pos, math: true });
            pos += text.length;
            return;
        }
        for (const c of Array.from(el.childNodes)) walk(c);
    };
    walk(root);
    return units;
}

/**
 * Canonical offset of a Range endpoint inside a section. Endpoints inside a
 * math unit snap to its bounds (there are no glyph-level positions in TeX
 * space); element-boundary endpoints snap to the adjacent unit. Returns
 * null for endpoints outside the section's text.
 */
export function canonicalOffsetOf(
    units: TextUnit[],
    container: Node,
    offset: number,
    forStart: boolean,
): number | null {
    for (const u of units) {
        if (!u.math && u.node === container) {
            return u.start + Math.min(Math.max(offset, 0), u.text.length);
        }
    }
    for (const u of units) {
        if (u.math && (u.node === container || u.node.contains(container))) {
            return forStart ? u.start : u.start + u.text.length;
        }
    }
    if (container.nodeType === Node.ELEMENT_NODE) {
        const el = container as Element;
        const next = el.childNodes[offset] ?? null;
        const prev = el.childNodes[offset - 1] ?? null;
        const firstUnitIn = (n: Node): TextUnit | undefined =>
            units.find((u) => u.node === n || n.contains(u.node));
        const lastUnitIn = (n: Node): TextUnit | undefined => {
            for (let i = units.length - 1; i >= 0; i--) {
                const u = units[i]!;
                if (u.node === n || n.contains(u.node)) return u;
            }
            return undefined;
        };
        if (forStart) {
            const u = (next && firstUnitIn(next)) || (prev && lastUnitIn(prev));
            return u ? (next && firstUnitIn(next) ? u.start : u.start + u.text.length) : null;
        }
        const u = (prev && lastUnitIn(prev)) || (next && firstUnitIn(next));
        return u ? (prev && lastUnitIn(prev) ? u.start + u.text.length : u.start) : null;
    }
    return null;
}

/** Canonical offsets `[start, end)` of `range` within a section, or null. */
export function rangeToOffsets(
    units: TextUnit[],
    range: Range,
): { start: number; end: number } | null {
    const start = canonicalOffsetOf(
        units,
        range.startContainer,
        range.startOffset,
        true,
    );
    if (start === null) return null;
    const end = canonicalOffsetOf(
        units,
        range.endContainer,
        range.endOffset,
        false,
    );
    if (end === null || end < start) return null;
    return { start, end };
}

/**
 * The Range covering canonical offsets `[start, end)` of a section. A
 * boundary inside a math unit expands to that whole formula.
 */
export function offsetsToRange(
    doc: Document,
    units: TextUnit[],
    start: number,
    end: number,
): Range | null {
    if (units.length === 0 || end < start) return null;
    const range = doc.createRange();
    const place = (offset: number, isStart: boolean): boolean => {
        for (const u of units) {
            const uEnd = u.start + u.text.length;
            const inside = isStart
                ? offset >= u.start && offset < uEnd
                : offset > u.start && offset <= uEnd;
            if (!inside) continue;
            if (u.math) {
                const childCount = u.node.childNodes.length;
                if (isStart) {
                    range.setStart(u.node, 0);
                } else {
                    range.setEnd(u.node, childCount);
                }
            } else if (isStart) {
                range.setStart(u.node, offset - u.start);
            } else {
                range.setEnd(u.node, offset - u.start);
            }
            return true;
        }
        return false;
    };
    // A collapsed range has no "inside" for its end — pin it to the start.
    if (start === end) {
        if (!place(start, true)) return null;
        range.collapse(true);
        return range;
    }
    if (!place(start, true) || !place(end, false)) return null;
    return range;
}

/**
 * Whitespace-normalized selection text, mirroring the engine's
 * `range.ts::getInnerText` (rendered-text semantics, so block boundaries
 * become newlines). The wrapper is measured offscreen — it must stay
 * rendered: `visibility: hidden` makes Chromium return "" from innerText.
 */
export function getRangeText(range: Range): string {
    const doc = range.commonAncestorContainer.ownerDocument;
    if (!doc?.body) {
        return range.toString();
    }
    const wrapper = doc.createElement("div");
    wrapper.style.position = "fixed";
    wrapper.style.left = "-10000px";
    wrapper.style.top = "0";
    wrapper.append(range.cloneContents());
    for (const math of Array.from(
        wrapper.querySelectorAll("mjx-container, .math, .math-inline, .math-block"),
    )) {
        if (math.parentElement?.closest("mjx-container, .math, .math-inline, .math-block")) {
            continue;
        }
        math.replaceWith(doc.createTextNode(mathUnitText(math)));
    }
    doc.body.append(wrapper);
    let text = wrapper.innerText;
    wrapper.remove();
    if (!text) {
        // Defensive: never drop an annotation because innerText came back
        // empty — fall back to the raw range text.
        text = range.toString();
    }
    return text;
}

/* ================================================================ */
/*  Fragment location (quote → canonical offsets)                    */
/* ================================================================ */

export interface FragmentMatch {
    start: number;
    end: number;
    /** Matched a fuzzy subset — the fragment text should be refreshed. */
    repaired?: boolean;
}

/** Longest common contiguous substring — length and location in both. */
export function lcsSubstring(
    a: string,
    b: string,
): { length: number; indexInA: number; indexInB: number } {
    let best = 0;
    let bestA = -1;
    let bestB = -1;
    let prev = new Uint16Array(b.length + 1);
    let curr = new Uint16Array(b.length + 1);
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            if (a[i - 1] === b[j - 1]) {
                curr[j] = prev[j - 1]! + 1;
                if (curr[j]! > best) {
                    best = curr[j]!;
                    bestA = i - best;
                    bestB = j - best;
                }
            } else {
                curr[j] = 0;
            }
        }
        [prev, curr] = [curr, prev];
        curr.fill(0);
    }
    return { length: best, indexInA: bestA, indexInB: bestB };
}

/** `text` without whitespace, plus `flat index → text index`. */
export interface FlatText {
    flat: string;
    map: number[];
}

export function flattenWhitespace(text: string): FlatText {
    const map: number[] = [];
    let flat = "";
    let last = 0;
    const take = (end: number): void => {
        flat += text.slice(last, end);
        for (let i = last; i < end; i++) map.push(i);
    };
    const whitespace = /\s+/g;
    for (let m = whitespace.exec(text); m; m = whitespace.exec(text)) {
        take(m.index);
        last = m.index + m[0].length;
    }
    take(text.length);
    return { flat, map };
}

/** Fuzzy matching works on at most this many leading characters. */
const FUZZY_NEEDLE_CAP = 240;
const FUZZY_HAYSTACK_CAP = 4000;

/** Edited characters tolerated while following a quote's flank. */
const FUZZY_EDIT_FRACTION = 0.3;
/** However short the flank, this many edited characters are affordable. */
const FUZZY_MIN_BUDGET = 4;
/** After an edit, quote and text may shift by this many steps in total. */
const RESYNC_WINDOW = 4;
/** Matching characters that confirm quote and text run in step again. */
const RESYNC_RUN = 2;
/** The quote's common core must be at least this long (capped for long quotes). */
const SEED_MIN_LENGTH = 60;
/** Of the quote, at least this fraction must be found for a fuzzy match. */
const FUZZY_MIN_COVERAGE = 0.6;
/** Where a quote may legitimately stop: the end of a sentence, clause or line. */
const BOUNDARY = /[\s。！？；，、．.,!?;:：…—\-()"“”‘’「」『』《》〈〉【】[\]]/;

/**
 * Quote and text ran out of step at quote `i` / text `j` while walking in
 * direction `dir` toward the flank's end `limit`. Find the smallest shift
 * of each side after which they run in step again — an insertion shifts
 * the text, a deletion the quote, a substitution both. Null when the text
 * simply stops being the quote.
 */
function resync(
    needle: string,
    text: string,
    i: number,
    j: number,
    dir: -1 | 1,
    limit: number,
): { di: number; dj: number } | null {
    const same = (qi: number, ti: number): boolean =>
        qi >= 0 &&
        qi < needle.length &&
        ti >= 0 &&
        ti < text.length &&
        needle[qi] === text[ti];
    for (let span = 1; span <= RESYNC_WINDOW; span++) {
        for (let di = 0; di <= span; di++) {
            const dj = span - di;
            let qi = i + dir * di;
            let ti = j + dir * dj;
            let run = 0;
            while (qi !== limit && run < RESYNC_RUN && same(qi, ti)) {
                run++;
                qi += dir;
                ti += dir;
            }
            // Reaching the flank's end — or the end of the text — counts,
            // however short the run left.
            if (
                run >= RESYNC_RUN ||
                (run > 0 && (qi === limit || ti < 0 || ti >= text.length))
            ) {
                return { di, dj };
            }
        }
    }
    return null;
}

/**
 * Follow the quote's `i0`..`i1` part through the text from `j`, one
 * character at a time. An edit costs its size against a budget
 * proportionate to the flank, and the walk stops cleanly where the text
 * stops being the quote — a deleted or moved tail is not swallowed.
 * Returns how far the match reaches, in the quote and in the text.
 * `dir` is −1 through the quote's prefix, +1 through its suffix.
 */
function followQuote(
    needle: string,
    text: string,
    i0: number,
    i1: number,
    j: number,
    dir: -1 | 1,
): { quote: number; text: number } {
    let i = i0;
    let budget = Math.max(
        FUZZY_MIN_BUDGET,
        Math.floor(Math.abs(i1 - i0) * FUZZY_EDIT_FRACTION),
    );
    while ((dir === 1 ? i < i1 : i > i1) && j >= 0 && j < text.length) {
        if (needle[i] === text[j]) {
            i += dir;
            j += dir;
            continue;
        }
        const shift = resync(needle, text, i, j, dir, i1);
        if (!shift || shift.di + shift.dj > budget) break;
        budget -= shift.di + shift.dj;
        i += dir * shift.di;
        j += dir * shift.dj;
    }
    return { quote: i, text: j };
}

/**
 * Locate a fragment's text inside a section's canonical text. Exact match
 * wins (the occurrence nearest the stored offset); then a
 * whitespace-insensitive match (hard-wrapped lines, legacy quotes); then —
 * only when `allowFuzzy` — a match for text that was edited since the
 * annotation was made: a common core must have survived, and the quote's
 * flanks are followed through the text next to it, so the match keeps the
 * annotation's extent. Most of the quote has to be found.
 *
 * Callers allow the fuzzy step only where the fragment's own line hint
 * points; everywhere else a merely similar passage must not match. A
 * `minCoverage` above {@linkcode FUZZY_MIN_COVERAGE} asks for a strong
 * match — nearly all of the quote — which is safe without a hint.
 */
export function locateFragment(
    text: string,
    fragment: Pick<TextQuoteFragment, "text" | "offset">,
    allowFuzzy: boolean,
    flatText?: FlatText,
    minCoverage = FUZZY_MIN_COVERAGE,
): FragmentMatch | null {
    const needle = fragment.text;
    if (!needle) return null;

    let best = -1;
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) {
        if (best === -1 || Math.abs(i - fragment.offset) < Math.abs(best - fragment.offset)) {
            best = i;
        }
    }
    if (best !== -1) return { start: best, end: best + needle.length };

    const flatNeedle = needle.replace(/\s+/g, "");
    if (flatNeedle.length < 2) return null;
    const { flat, map } = flatText ?? flattenWhitespace(text);
    let hit = -1;
    if (flatNeedle.length <= flat.length) {
        for (let i = flat.indexOf(flatNeedle); i !== -1; i = flat.indexOf(flatNeedle, i + 1)) {
            if (hit === -1 || Math.abs(i - fragment.offset) < Math.abs(hit - fragment.offset)) {
                hit = i;
            }
        }
    }
    if (hit !== -1) {
        return {
            start: map[hit]!,
            end: map[hit + flatNeedle.length - 1]! + 1,
        };
    }

    if (!allowFuzzy || flatNeedle.length < 4) return null;
    const probe = flatNeedle.slice(0, FUZZY_NEEDLE_CAP);
    const seedMin = Math.max(
        4,
        Math.ceil(0.4 * Math.min(probe.length, SEED_MIN_LENGTH)),
    );
    // The stored offset counts whitespace, the flattened text does not.
    const skipped = (text.slice(0, fragment.offset).match(/\s/g) ?? []).length;
    const center = Math.min(Math.max(fragment.offset - skipped, 0), flat.length);
    const from = Math.max(0, center - FUZZY_HAYSTACK_CAP / 2);
    const to = Math.min(flat.length, center + FUZZY_HAYSTACK_CAP / 2);
    let core = lcsSubstring(probe, flat.slice(from, to));
    if (core.length < seedMin) {
        core = lcsSubstring(probe, flat);
        if (core.length < seedMin) return null;
    } else {
        core = { ...core, indexInB: core.indexInB + from };
    }
    // The core is what survived edits unbroken; the flanks are followed
    // through the text next to it.
    const head = followQuote(
        flatNeedle,
        flat,
        core.indexInA - 1,
        -1,
        core.indexInB - 1,
        -1,
    );
    const tail = followQuote(
        flatNeedle,
        flat,
        core.indexInA + core.length,
        flatNeedle.length,
        core.indexInB + core.length,
        1,
    );
    const start = head.text + 1;
    const end = tail.text;
    if (end <= start) return null;
    const found = tail.quote - (head.quote + 1);
    if (found < Math.ceil(flatNeedle.length * minCoverage)) return null;
    // A flank that gave up early must have stopped where a sentence, clause
    // or line stops. Otherwise this is not the edited quote but a similar
    // passage (a sibling list item, a parallel sentence).
    const charBefore = map[start]! > 0 ? text[map[start]! - 1]! : "";
    const charAfter = end < flat.length ? text[map[end]!]! : "";
    // (The start and the end of the text count as boundaries.)
    if (head.quote >= 0 && charBefore !== "" && !BOUNDARY.test(charBefore)) return null;
    if (tail.quote < flatNeedle.length && charAfter !== "" && !BOUNDARY.test(charAfter)) {
        return null;
    }
    return { start: map[start]!, end: map[end - 1]! + 1, repaired: true };
}

/* ================================================================ */
/*  Blocks (notes / areas)                                           */
/* ================================================================ */

/** Cap for stored block signatures (sidecar size sanity). */
export const BLOCK_SIGNATURE_MAX = 200;

/** Basename without extension — image identity is extension-agnostic. */
function basename(path: string): string {
    return path
        .split(/[?#]/)[0]!
        .split(/[\\/]/)
        .pop()!
        .replace(/\.[a-z0-9]{1,5}$/i, "");
}

/** Unique image/file names referenced by `el` (blank-text block identity). */
function imageFingerprint(el: Element): string {
    const names: string[] = [];
    const collect = (node: Element): void => {
        for (const attr of ["src", "alt", "href", "data-src"]) {
            const value = node.getAttribute(attr);
            if (value) names.push(basename(value));
        }
    };
    collect(el);
    for (const child of Array.from(
        el.querySelectorAll("[src], [alt], [href], [data-src]"),
    )) {
        collect(child);
    }
    return [...new Set(names.filter(Boolean))].join(" ");
}

const normalizeSpace = (value: string): string => value.replace(/\s+/g, " ").trim();

/**
 * Identity of a block across renders: its canonical text — or, for
 * blank-text blocks (image paragraphs), the names of the files it shows.
 */
export function blockSignature(el: Element): string {
    const text = normalizeSpace(canonicalTextOf(el));
    if (text) return text.slice(0, BLOCK_SIGNATURE_MAX);
    return imageFingerprint(el).slice(0, BLOCK_SIGNATURE_MAX);
}

const BLOCK_SELECTOR = [
    "p",
    "li",
    "td",
    "th",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "figcaption",
    "dt",
    "dd",
    "hr",
    "mjx-container",
    ".callout",
    ".callout-content",
    ".math-block",
].join(",");

/**
 * The block inside `sectionEl` a note/area anchors to. An identical
 * signature wins (deepest match); then — only when `allowFuzzy`, i.e. the
 * anchor's line hint points at this section — a signature that grew or
 * shrank but still contains most of the other, and finally a
 * longest-common-substring match covering 60 % of both sides. `minScore`
 * drops the weaker kinds (1 = identical, 0.9 = containment).
 */
export function findBlock(
    sectionEl: Element,
    signature: string,
    allowFuzzy: boolean,
    minScore = 0,
): HTMLElement | null {
    const want = normalizeSpace(signature);
    if (!want) return null;
    const candidates: Element[] = [
        sectionEl,
        ...Array.from(sectionEl.querySelectorAll(BLOCK_SELECTOR)),
    ];
    let best: { el: HTMLElement; score: number } | null = null;
    for (const el of candidates) {
        const sig = normalizeSpace(blockSignature(el));
        if (!sig) continue;
        let score = 0;
        if (sig === want) {
            score = 1;
        } else if (allowFuzzy) {
            if (
                want.length >= 8 &&
                Math.min(sig.length, want.length) /
                    Math.max(sig.length, want.length) >=
                    0.5 &&
                (sig.includes(want) || want.includes(sig))
            ) {
                score = 0.9;
            } else if (sig.length >= 4 && want.length >= 4) {
                const probe = want.slice(0, FUZZY_NEEDLE_CAP);
                const hay = sig.slice(0, FUZZY_HAYSTACK_CAP);
                const { length } = lcsSubstring(probe, hay);
                const cover = length / Math.min(probe.length, hay.length);
                if (cover >= 0.6) score = cover * 0.8;
            }
        }
        if (score === 0 || score < minScore) continue;
        // On a tie, a nested block wins over its ancestor (the innermost
        // block is what `blockFromPoint` would have picked); otherwise the
        // first match in document order wins.
        if (
            !best ||
            score > best.score ||
            (score === best.score && best.el.contains(el))
        ) {
            best = { el: el as HTMLElement, score };
        }
    }
    return best?.el ?? null;
}

/* ================================================================ */
/*  Hit-testing                                                      */
/* ================================================================ */

const BLOCK_ELEMENTS = new Set([
    "DIV",
    "P",
    "LI",
    "OL",
    "UL",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "TD",
    "TH",
    "DL",
    "DT",
    "DD",
    "SECTION",
    "HEADER",
    "FOOTER",
    "ASIDE",
    "NAV",
    "ARTICLE",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "BLOCKQUOTE",
    "PRE",
    "HR",
    "FIGURE",
    "FIGCAPTION",
    "DETAILS",
]);

/** Whether an element is a layout block (engine `nodes.ts::isBlock`). */
export function isBlock(element: Element): boolean {
    const display = getComputedStyle(element).display;
    return (
        (!!display &&
            /^(block|list-item|table-cell|table|flex)$/.test(display)) ||
        BLOCK_ELEMENTS.has(element.tagName)
    );
}

/** `instanceof HTMLElement` that also holds for a popout window's elements. */
const isHtmlElement = (el: Element): el is HTMLElement =>
    el instanceof (el.ownerDocument.defaultView ?? window).HTMLElement;

/** Nearest block ancestor (inclusive) — what a note anchors to. */
export function getContainingBlock(
    element: Element | null,
): HTMLElement | null {
    let el = element;
    while (el) {
        if (isHtmlElement(el) && isBlock(el)) return el;
        el = el.parentElement;
    }
    return null;
}

/** Caret position at a viewport point, in this engine. */
export function caretRangeFromPoint(
    doc: Document,
    x: number,
    y: number,
): Range | null {
    const fn = (
        doc as Document & {
            caretRangeFromPoint?: (x: number, y: number) => Range | null;
        }
    ).caretRangeFromPoint;
    return fn ? fn.call(doc, x, y) : null;
}

/**
 * The block under a screen point — engine `_getNoteTargetRange` semantics:
 * images anchor directly, everything else resolves the caret position and
 * climbs to its containing block. Elements of the annotation layer itself
 * are see-through: the content underneath is what gets hit.
 */
export function blockFromPoint(
    doc: Document,
    x: number,
    y: number,
): HTMLElement | null {
    const hit = doc.elementsFromPoint(x, y).find(
        (el) => !el.closest(".zr-layer, .zr-toolbar"),
    );
    if (!hit) return null;
    if (isHtmlElement(hit) && hit.tagName === "IMG") {
        return getContainingBlock(hit.parentElement) ?? hit;
    }
    const caret = caretRangeFromPoint(doc, x, y);
    const node = caret?.startContainer ?? hit;
    const element =
        node.nodeType === Node.ELEMENT_NODE
            ? (node as Element)
            : node.parentElement;
    return element ? getContainingBlock(element) : null;
}

/**
 * Text of the nearest heading at or above `sectionEl` — the reading-mode
 * stand-in for Zotero's page label.
 */
export function nearestHeadingLabel(sectionEl: Element | null): string {
    let el: Element | null = sectionEl;
    for (let hops = 0; el && hops < 400; hops++, el = el.previousElementSibling) {
        const heading = el.matches("h1, h2, h3, h4, h5, h6")
            ? el
            : el.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6");
        if (heading) {
            return heading.textContent?.replace(/\s+/g, " ").trim() ?? "";
        }
    }
    return "";
}
