/**
 * Reader document cache.
 *
 * It serves two purposes:
 *
 * 1. It coalesces overlapping `loadDocument`/`renderReader` calls inside a
 *    single view, so a rapid re-open does not read the file or create a
 *    second object URL.
 * 2. It owns the object URL lifecycle and revokes every live URL on plugin
 *    unload.
 */

import type { TFile } from "obsidian";

export type ReaderDocumentType = "pdf" | "epub" | "snapshot";

export interface LocalReaderDocumentFormat {
    mimeType: string;
    readerType: ReaderDocumentType;
}

/** Map the vault extensions the reader can open to Reader input metadata. */
export function getLocalReaderDocumentFormat(
    extension: string,
): LocalReaderDocumentFormat {
    switch (extension.toLowerCase()) {
        case "pdf":
            return { mimeType: "application/pdf", readerType: "pdf" };
        case "epub":
            return {
                mimeType: "application/epub+zip",
                readerType: "epub",
            };
        case "html":
            return { mimeType: "text/html", readerType: "snapshot" };
        default:
            throw new Error(`Unsupported reader extension: ${extension}`);
    }
}

/** Cache identity for one immutable snapshot of a vault file. */
export function getLocalReaderDocumentKey(file: TFile): string {
    return JSON.stringify([
        "local",
        file.path,
        file.stat.mtime,
        file.stat.size,
    ]);
}

export interface ReaderDocumentSource {
    blob: Blob;
}

export interface ReaderDocumentLease {
    readonly url: string;
    release(): void;
}

interface ReadyDocument {
    url: string;
}

interface CacheEntry {
    refs: number;
    ready?: ReadyDocument;
    promise: Promise<ReadyDocument>;
}

export interface ReaderDocumentAcquireOptions {
    /** Set false for mutable sources whose current revision is unavailable. */
    reuse?: boolean;
}

/** Shares immutable attachment bytes while at least one Reader references them. */
export class ReaderDocumentCache {
    private readonly entries = new Map<string | symbol, CacheEntry>();
    private disposed = false;

    async acquire(
        key: string,
        load: () => Promise<ReaderDocumentSource>,
        options: ReaderDocumentAcquireOptions = {},
    ): Promise<ReaderDocumentLease> {
        if (this.disposed) {
            throw new Error("Reader document cache is disposed");
        }

        const entryKey = options.reuse === false ? Symbol(key) : key;
        let entry = this.entries.get(entryKey);
        if (!entry) {
            const newEntry: CacheEntry = {
                refs: 0,
                promise: Promise.resolve()
                    .then(load)
                    .then((source) => {
                        const ready: ReadyDocument = {
                            url: URL.createObjectURL(source.blob),
                        };
                        newEntry.ready = ready;

                        if (
                            this.disposed ||
                            this.entries.get(entryKey) !== newEntry
                        ) {
                            URL.revokeObjectURL(ready.url);
                            throw new Error(
                                "Reader document cache was disposed while loading",
                            );
                        }

                        return ready;
                    }),
            };
            entry = newEntry;
            this.entries.set(entryKey, entry);
        }

        entry.refs++;
        let ready: ReadyDocument;
        try {
            ready = await entry.promise;
        } catch (e) {
            this.releaseEntry(entryKey, entry);
            throw e;
        }
        if (this.disposed || this.entries.get(entryKey) !== entry) {
            this.releaseEntry(entryKey, entry);
            throw new Error("Reader document cache was disposed while loading");
        }

        let released = false;
        return {
            url: ready.url,
            release: () => {
                if (released) return;
                released = true;
                this.releaseEntry(entryKey, entry);
            },
        };
    }

    /** Revoke every live URL, including loads that finish after plugin unload. */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;

        for (const entry of this.entries.values()) {
            if (entry.ready) URL.revokeObjectURL(entry.ready.url);
        }
        this.entries.clear();
    }

    private releaseEntry(key: string | symbol, entry: CacheEntry): void {
        if (entry.refs > 0) entry.refs--;
        if (entry.refs !== 0 || this.entries.get(key) !== entry) return;

        this.entries.delete(key);
        if (entry.ready) URL.revokeObjectURL(entry.ready.url);
    }
}
