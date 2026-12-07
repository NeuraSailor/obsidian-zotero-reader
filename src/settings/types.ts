import type { ColorScheme, CustomReaderTheme } from "types/zotero-reader";

/** Reader color scheme mode. */
export type ReaderColorScheme =
    "light" | "dark" | "obsidian" | "obsidian-theme";

/**
 * Resolve the effective light/dark scheme: explicit settings win;
 * "obsidian"/"obsidian-theme" follow the host document's colorScheme
 * (one shared implementation for the reader view and the iframe bridge).
 */
export function resolveEffectiveColorScheme(
    scheme: ReaderColorScheme,
    bodyEl?: HTMLElement | null,
): ColorScheme {
    if (scheme === "light") return "light";
    if (scheme === "dark") return "dark";
    if (bodyEl && getComputedStyle(bodyEl).colorScheme === "dark") {
        return "dark";
    }
    return "light";
}

/** Full plugin settings shape persisted to `data.json`. */
export interface ZoteroReaderSettings {
    /** PDF/EPUB/HTML reader module (the engine view and its file takeover). */
    enablePdfReader: boolean;
    /** Markdown annotation module (reader toolbar, sidebar, popups on reading mode). */
    enableMarkdownAnnotations: boolean;
    /** Markdown: the reader toolbar inside the reading view. */
    markdownToolbar: boolean;
    /** Markdown: the annotations sidebar (and its outline tab). */
    markdownSidebar: boolean;
    /** Markdown: the outline tab of the sidebar. */
    markdownOutline: boolean;
    /** Markdown: the color palette that appears on a text selection. */
    markdownPalette: boolean;
    /** Markdown: the annotation popup next to an annotation. */
    markdownPopup: boolean;
    /** Markdown: the note and area tools (and their commands). */
    markdownNoteArea: boolean;
    /** Take over pdf/epub/html file extensions from the built-in viewers. */
    overwriteViewer: boolean;
    readerColorScheme: ReaderColorScheme;
    defaultLightTheme: string;
    defaultDarkTheme: string;
    /** Auto-revert the note/text/image annotation tools to the pointer after each use. */
    autoDisableNoteImageTextTools: boolean;
    /** Custom font family for EPUB documents; "" uses the book's own font. */
    epubFontFamily: string;
    /**
     * Folder that stores the `.zf.json` annotation sidecars; "" keeps them
     * next to the attachment (same layout as ZotFlow, data-compatible).
     */
    localSidecarFolder: string;
    /** Folder that stores PNG exports of image/ink annotations. */
    annotationImageFolder: string;
}

/** Top-level key addressable by Obsidian's declarative settings controls. */
export type SettingKey = Extract<keyof ZoteroReaderSettings, string>;

/** Persisted reader view state for a single attachment, keyed by vault path. */
export interface ViewStateEntry {
    primaryViewState?: Record<string, unknown>;
    secondaryViewState?: Record<string, unknown>;
    lightTheme?: string;
    darkTheme?: string;
}

/**
 * Full shape of data.json.
 * Settings and non-settings data are stored as separate top-level keys.
 */
export interface ZoteroReaderPluginData {
    settings: ZoteroReaderSettings;
    customThemes: CustomReaderTheme[];
    viewStates: Record<string, ViewStateEntry>;
}

/** Default values for all `ZoteroReaderSettings` fields. */
export const DEFAULT_SETTINGS: ZoteroReaderSettings = {
    enablePdfReader: true,
    enableMarkdownAnnotations: true,
    markdownToolbar: true,
    markdownSidebar: true,
    markdownOutline: true,
    markdownPalette: true,
    markdownPopup: true,
    markdownNoteArea: true,
    overwriteViewer: true,
    readerColorScheme: "obsidian-theme",
    defaultLightTheme: "obsidian",
    defaultDarkTheme: "obsidian",
    autoDisableNoteImageTextTools: true,
    epubFontFamily: "",
    localSidecarFolder: "",
    annotationImageFolder: "Source/Images",
};

/** Which parts of the Markdown annotation layer a controller builds. */
export interface MarkdownFeatures {
    toolbar: boolean;
    sidebar: boolean;
    outline: boolean;
    palette: boolean;
    popup: boolean;
    noteArea: boolean;
}

/** The features of `settings` (all on when a module is enabled). */
export function markdownFeaturesOf(
    settings: ZoteroReaderSettings,
): MarkdownFeatures {
    return {
        toolbar: settings.markdownToolbar,
        sidebar: settings.markdownSidebar,
        outline: settings.markdownOutline,
        palette: settings.markdownPalette,
        popup: settings.markdownPopup,
        noteArea: settings.markdownNoteArea,
    };
}
