import type { ZoteroReaderSettings } from "settings/types";
import type {
    MarkdownEditorProps,
    EmbeddableMarkdownEditor,
} from "ui/editor/markdown-editor";

/** Reader color scheme. */
export type ColorScheme = "light" | "dark";

/** Configuration object for initializing the embedded Zotero reader iframe. */
export interface CreateReaderOptions {
    data: { buf: Uint8Array; url: null } | { buf: null; url: string };
    type: string;
    platform?: string;

    password?: string;
    preview?: boolean;
    colorScheme?: ColorScheme;
    customThemes?: CustomReaderTheme[];
    lightTheme?: string;
    darkTheme?: string;

    annotations?: AnnotationJSON[];
    authorName?: string;
    sidebarOpen?: boolean;
    sidebarWidth?: number;
    primaryViewState?: Record<string, unknown>;
    secondaryViewState?: Record<string, unknown>;
    readOnly?: boolean;
    autoDisableNoteTool?: boolean;
    autoDisableTextTool?: boolean;
    autoDisableImageTool?: boolean;
    fontFamily?: string;
}

/** Discriminated union of all events the reader iframe can emit to the parent. */
export type ChildEvents =
    | { type: "error"; code: string; message: string }
    | { type: "addToNote" }
    | { type: "annotationsSaved"; annotations: AnnotationJSON[] }
    | { type: "annotationsDeleted"; ids: string[] }
    | { type: "viewStateChanged"; state: unknown; primary: boolean }
    | {
          type: "openTagsPopup";
          annotationID: unknown;
          left: number;
          top: number;
      }
    | { type: "closePopup"; data: unknown }
    | { type: "openLink"; url: string }
    | { type: "sidebarToggled"; open: boolean }
    | { type: "sidebarWidthChanged"; width: number }
    | {
          type: "setDataTransferAnnotations";
          dataTransfer: unknown;
          annotations: unknown;
          fromText: unknown;
      }
    | {
          type: "confirm";
          title: string;
          text: string;
          confirmationButtonTitle: string;
      }
    | { type: "rotatePages"; pageIndexes: unknown; degrees: unknown }
    | { type: "deletePages"; pageIndexes: unknown; degrees: unknown }
    | { type: "toggleContextPane" }
    | { type: "textSelectionAnnotationModeChanged"; mode: unknown }
    | { type: "saveCustomThemes"; customThemes: unknown }
    | { type: "setLightTheme"; theme: unknown }
    | { type: "setDarkTheme"; theme: unknown };

/**
 * A place in the document, in both directions: the reader hands one out for
 * the current selection, and the parent hands one back to move the reader.
 *
 * Only the fields this plugin reads or writes are named. The rest of the
 * object is Zotero's, so the shape stays open.
 */
export interface ReaderNavigation {
    annotationID?: string;
    pageLabel?: string;
    position?: ZoteroPosition;
    [key: string]: unknown;
}

/** Penpal API exposed by the parent (Obsidian) to the reader iframe. */
export type ParentAPI = {
    /** Always unavailable: the SDT "reading mode" is a ZotFlow Extension Pack feature. */
    getSDTPack: (options: {
        password?: string;
        onProgress?: (progress: number) => void;
    }) => Promise<ReaderSDTPackResult>;
    getBlobUrlMap: () => Record<string, string>;
    handleEvent: (evt: ChildEvents) => void;
    isAndroidApp: () => boolean;
    isLocalReader: () => boolean;
    getOrigin: () => string;
    /** Obsidian's own MathJax configuration, handed to the reader verbatim. */
    getMathJaxConfig: () => Record<string, unknown>;
    getStyleSheets: () => StyleSheetList;
    getColorScheme: () => ColorScheme;
    getPluginSettings: () => ZoteroReaderSettings;
    getLinkToSelection: (
        text: string,
        navigationInfo: ReaderNavigation,
    ) => string;
    handleSetDataTransferAnnotations: (
        dataTransfer: DataTransfer,
        annotations: AnnotationJSON[],
        fromText?: boolean,
    ) => void;
    copyAnnotationCitation: (
        annotations: AnnotationJSON[],
        format: string,
    ) => void;
    createAnnotationEditor: (
        container: HTMLElement,
        options: Partial<MarkdownEditorProps>,
    ) => EmbeddableMarkdownEditor;
    renderMarkdownToContainer: (
        container: HTMLElement,
        text: string,
    ) => { unload: () => void };
};

/** The upstream Reader owns successful SDT results for the lifetime of its document. */
export type ReaderSDTPackResult =
    | {
          ok: true;
          bytes: ArrayBuffer;
          packVersion: number;
          schemaMajorVersion: number;
      }
    | { ok: false; reason: "unavailable" | "failed" };

/** Penpal API exposed by the reader iframe to the parent — init, navigate, annotate, destroy. */
export type ChildAPI = {
    initReader: (opts: CreateReaderOptions) => Promise<boolean>;
    setColorScheme: (colorScheme: ColorScheme) => Promise<boolean>;
    addAnnotation: (annotation: AnnotationJSON) => Promise<boolean>;
    refreshAnnotations: (annotations: AnnotationJSON[]) => Promise<boolean>;
    navigate: (navigationInfo: ReaderNavigation) => Promise<boolean>;
    destroy: () => Promise<boolean>;
};

/** Annotation position in a PDF page. */
export interface ZoteroPosition {
    pageIndex: number;
    rects: number[][];
}

/**
 * Annotation position on a DOM document (Markdown annotate view / engine
 * snapshot mode): a CSS selector on the containing block element, optionally
 * refined by character offsets within that element's text.
 */
export interface CssSelectorPosition {
    type: "CssSelector";
    value: string;
    refinedBy?: TextPositionSelector;
    /**
     * Fork overlay convention: icon offset in px from the anchored block's
     * rect top-left (note/text/image/ink annotations). Absent = derive the
     * position from the block (notes fall back to the right-edge spot).
     */
    zrOffsetX?: number;
    zrOffsetY?: number;
    /** Overlay annotation geometry: box size in px (image/text annotations). */
    zrWidth?: number;
    zrHeight?: number;
    /**
     * Fork anchor-repair field: the quote (text annotations: the selected
     * text; block annotations: the block's text or image-attribute
     * signature) this anchor was created against. When the content-hash id
     * changes because the source text was edited, the quote re-anchors the
     * annotation by fuzzy matching. Absent on legacy sidecars — backfilled
     * automatically while the anchor still resolves.
     */
    zrQuote?: string;
}

export interface TextPositionSelector {
    type: "TextPositionSelector";
    start: number;
    end: number;
}

/**
 * One per-section piece of a text annotation (native Markdown annotations).
 * `text` is the canonical text of the span (math collapsed to `$TeX$`), the
 * anchor's identity; `line` is the source line of its section when last
 * resolved (-1 = unknown, e.g. right after a legacy migration) — a hint
 * only, refreshed whenever the fragment is resolved; `offset` is the
 * span's start in the section's canonical text, a tie-breaker for
 * repeated text and the secondary document-order key.
 */
export interface TextQuoteFragment {
    line: number;
    text: string;
    offset: number;
}

/**
 * Text annotation anchor for native Markdown annotations: resolved against
 * each reading-mode section as Obsidian renders it. A selection crossing
 * section boundaries yields one fragment per section.
 */
export interface TextQuotePosition {
    type: "TextQuote";
    fragments: TextQuoteFragment[];
}

/**
 * Point (note) / rectangle (area) anchor for native Markdown annotations:
 * fractions of the border box of a block inside a section, identified by
 * its text signature (or image-name fingerprint). `w`/`h` are absent for
 * point anchors.
 */
export interface BlockAnchorPosition {
    type: "BlockAnchor";
    line: number;
    block: string;
    x: number;
    y: number;
    w?: number;
    h?: number;
}

/** Where an annotation lives: PDF page geometry or a Markdown anchor. */
export type AnnotationPosition =
    | ZoteroPosition
    | CssSelectorPosition
    | TextQuotePosition
    | BlockAnchorPosition;

/** Union of Zotero annotation kinds. */
export type AnnotationType =
    | "highlight"
    | "underline"
    | "note"
    | "image"
    | "text"
    | "ink"
    | "eraser";

/** Serialized annotation object exchanged between the reader iframe and the plugin. */
export interface AnnotationJSON {
    libraryID?: number;
    /** Attachment item key this annotation belongs to (ZotFlow addition). */
    parentItem?: string;
    id: string;
    type: AnnotationType;
    /** A `data:image/png;base64,...` URI, split and decoded on save. */
    image?: string;
    isExternal?: boolean;
    authorName?: string;
    isAuthorNameAuthoritative?: boolean;
    lastModifiedByUser?: string | number;
    readOnly?: boolean;
    text?: string | null;
    comment?: string;
    pageLabel?: string;
    color?: string;
    sortIndex?: string;
    position: AnnotationPosition;
    tags: Array<{
        name: string;
        color?: string;
        position?: number;
    }>;
    dateModified: string;
    /** Legacy field kept for older sidecars; the engine writes dateCreated. */
    dateAdded?: string;
    dateCreated?: string;
}

/** User-defined reader color theme. */
export interface CustomReaderTheme {
    id: string;
    label: string;
    background: string;
    foreground: string;
}
