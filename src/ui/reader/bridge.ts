import type {
    ChildAPI,
    ParentAPI,
    CreateReaderOptions,
    ColorScheme,
    ChildEvents,
    AnnotationJSON,
    ReaderNavigation,
} from "types/zotero-reader";

import { EditorView } from "@codemirror/view";
import { Component, MarkdownRenderer, Platform } from "obsidian";
import { v4 as uuidv4 } from "uuid";
import { connect, WindowMessenger, type Connection } from "penpal";
import { getBlobUrls } from "bundle-assets/inline-assets";
import { services } from "services/services";
import { resolveEffectiveColorScheme } from "settings/types";

import type { LocalDataManager } from "data/local-data-manager";
import type { TFile } from "obsidian";
import {
    createEmbeddableMarkdownEditor,
    EmbeddableMarkdownEditor,
    type MarkdownEditorProps,
} from "ui/editor/markdown-editor";

type BridgeState =
    | "idle"
    | "connecting"
    | "bridge-ready"
    | "reader-ready"
    | "disposing"
    | "disposed";

// The bootstrap signature we temporarily install on the CHILD window.
type DirectBridgeBootstrap = () => {
    token: string;
    parent: ParentAPI;
    register: (childAPI: ChildAPI, token: string) => Promise<{ ok: boolean }>;
};

/** The child realm, while the bootstrap is parked on it. */
type BridgeChildWindow = Window & {
    __OBSIDIAN_BRIDGE__?: DirectBridgeBootstrap;
};

/**
 * Build a `[[vaultPath#page=N#annotation=<encoded>|text]]` link that opens
 * this attachment in the reader, navigated to the annotation. Works for any
 * vault file, no source note required.
 */
function buildAnnotationLink(
    attachment: TFile,
    navigationInfo: ReaderNavigation,
    text?: string,
): string {
    const encoded = encodeURIComponent(JSON.stringify(navigationInfo));
    const subpath = `${navigationInfo.pageLabel ? `#page=${navigationInfo.pageLabel}` : ""}#annotation=${encoded}`;
    const label = text ?? attachment.basename;
    return `[[${attachment.path}${subpath}|${label}]]`;
}

/** Derive a ReaderNavigation from a saved annotation (page + annotation id). */
function navigationFromAnnotation(anno: AnnotationJSON): ReaderNavigation {
    return {
        annotationID: anno.id,
        pageLabel: anno.pageLabel,
    };
}

/** Penpal-based state machine managing the reader iframe lifecycle and bidirectional RPC. */
export class IframeReaderBridge {
    private iframe: HTMLIFrameElement | null = null;
    private child?: ChildAPI; // Direct reference to Child API (replaces RemoteProxy<ChildAPI>)
    private _state: BridgeState = "idle";
    private afterBridgeReadyQueue: Array<() => Promise<void>> = [];
    private afterReaderReadyQueue: Array<() => Promise<void>> = [];
    private typedListeners = new Map<
        ChildEvents["type"],
        Set<(e: ChildEvents) => void>
    >();
    private connectTimeoutMs = 8000;
    private childDestroyTimeoutMs = 3000;
    private readyPromiseResolver: (() => void) | null = null;
    private connection: Connection | null = null;
    private reconnectTimer: ReturnType<Window["setTimeout"]> | null = null;
    private disconnectPromise: Promise<void> | null = null;
    private permanentlyDisposed = false;
    private readerInitPending = false;

    private editorList: EmbeddableMarkdownEditor[] = [];
    private rendererList: Component[] = [];
    private _readerOpts: CreateReaderOptions | undefined;

    private token: string | null = null;

    /**
     * Bumped by every `connect()`. A connect whose generation is stale (because
     * `reconnect()` superseded it) unwinds at its next checkpoint instead of
     * driving a child that has already been thrown away.
     */
    private connectGeneration = 0;

    /**
     * `load` events seen on the CURRENT iframe element. Obsidian reparents the
     * DOM when a panel is split or popped out, which reloads the iframe while
     * the element itself survives — so anything past the first load means the
     * child realm was replaced under us. Each `connect()` builds a new element,
     * so this resets naturally and a reconnect's own first load never counts.
     */
    private iframeLoadCount = 0;

    /** De-dupes overlapping reconnects (split, then immediately drag out). */
    private reconnectPromise: Promise<void> | null = null;

    constructor(
        private container: HTMLElement,
        private localAttachment?: TFile,
        private localDataManager?: LocalDataManager,
    ) {}

    private async waitWithTimeout<T>(
        promise: Promise<T>,
        timeoutMs: number,
        message: string,
    ): Promise<T> {
        let timeout: ReturnType<Window["setTimeout"]> | null = null;
        try {
            return await Promise.race([
                promise,
                new Promise<never>((_, reject) => {
                    timeout = window.setTimeout(
                        () => reject(new Error(message)),
                        timeoutMs,
                    );
                }),
            ]);
        } finally {
            if (timeout !== null) window.clearTimeout(timeout);
        }
    }

    /**
     * Listen to specific event types from the child iframe with type safety
     */
    onEventType<T extends ChildEvents["type"]>(
        eventType: T,
        cb: (e: Extract<ChildEvents, { type: T }>) => void,
    ) {
        if (!this.typedListeners.has(eventType)) {
            this.typedListeners.set(eventType, new Set());
        }
        const typedCb = cb;
        this.typedListeners.get(eventType)!.add(typedCb);
        return () => {
            const listeners = this.typedListeners.get(eventType);
            if (listeners) {
                listeners.delete(typedCb);
                if (listeners.size === 0) {
                    this.typedListeners.delete(eventType);
                }
            }
        };
    }

    private makeToken() {
        try {
            return uuidv4();
        } catch {
            return `${Math.random()}-${Date.now()}`;
        }
    }

    private buildParentAPI(): ParentAPI {
        return {
            // The SDT "reading mode" needs ZotFlow's Enhancement Pack; this
            // plugin always answers "unavailable" and the reader degrades
            // gracefully.
            getSDTPack: () => {
                return Promise.resolve({
                    ok: false,
                    reason: "unavailable",
                });
            },
            getBlobUrlMap: () => getBlobUrls(),

            isAndroidApp: () => Platform.isAndroidApp,

            isLocalReader: () => true,

            handleEvent: (evt) => {
                const ls = this.typedListeners.get(evt.type);
                if (ls) ls.forEach((l) => l(evt));
            },

            getOrigin: () => {
                return window.location.origin;
            },

            getMathJaxConfig: () => {
                // Obsidian loads MathJax onto the window; it is absent until the
                // first formula renders.
                const mathJax = (
                    window as {
                        MathJax?: { config?: Record<string, unknown> };
                    }
                ).MathJax;
                return mathJax?.config ?? {};
            },

            getColorScheme: () => {
                return getComputedStyle(document.body)
                    .colorScheme as ColorScheme;
            },

            getStyleSheets: () => {
                return document.styleSheets;
            },

            getPluginSettings: () => {
                return services.settings;
            },

            getLinkToSelection: (
                text: string,
                navigationInfo: ReaderNavigation,
            ) => {
                if (this.localAttachment) {
                    return buildAnnotationLink(
                        this.localAttachment,
                        navigationInfo,
                        text,
                    );
                }
                return "";
            },

            handleSetDataTransferAnnotations: (
                dataTransfer: DataTransfer,
                annotations: AnnotationJSON[],
                fromText?: boolean,
            ) => {
                if (fromText) {
                    dataTransfer.setData(
                        "text/plain",
                        annotations
                            .map((a) => a.text || "")
                            .join("\n")
                            .trim(),
                    );
                    return;
                }

                // Annotation drag: drop one navigable link per annotation.
                // Without ZotFlow source notes, "embed" means a link that
                // opens the attachment straight at the annotation.
                if (this.localAttachment && annotations.length) {
                    const content = annotations
                        .map((anno) =>
                            buildAnnotationLink(
                                this.localAttachment!,
                                navigationFromAnnotation(anno),
                            ),
                        )
                        .join("\n");
                    dataTransfer.setData("text/plain", content);
                } else {
                    dataTransfer.setData("text/plain", " ");
                }
            },

            copyAnnotationCitation: (
                annotations: AnnotationJSON[],
                format: string,
            ) => {
                // Fire-and-forget: async resolution + clipboard write.
                // CSL citation formats ("default"/"pandoc"/"footnote"/"wikilink")
                // are a ZotFlow feature; here they fall back to the plain
                // annotation texts so the reader's menu items stay functional.
                void (async () => {
                    try {
                        let text: string | undefined;
                        if (format === "text") {
                            text = annotations
                                .map((a) => a.text)
                                .filter(Boolean)
                                .join("\n");
                        } else if (format === "embed" && this.localAttachment) {
                            text = annotations
                                .map((a) =>
                                    buildAnnotationLink(
                                        this.localAttachment!,
                                        navigationFromAnnotation(a),
                                    ),
                                )
                                .join("\n");
                        } else {
                            text = annotations
                                .map((a) => a.text)
                                .filter(Boolean)
                                .join("\n");
                        }
                        if (text) {
                            await navigator.clipboard.writeText(text.trim());
                        }
                    } catch (e) {
                        services.logService.error(
                            "Failed to copy annotation",
                            "IframeReaderBridge",
                            e,
                        );
                    }
                })();
            },

            createAnnotationEditor: (
                container: HTMLElement,
                options: Partial<MarkdownEditorProps>,
            ) => {
                const editor = createEmbeddableMarkdownEditor(
                    services.app,
                    container,
                    {
                        ...options,
                        onBlur: (editor) => {
                            editor.activeCM.dispatch({
                                effects: EditorView.scrollIntoView(0, {
                                    y: "start",
                                }),
                            });
                        },
                        showLineNumbers: false,
                    },
                );
                this.editorList.push(editor);
                const originalOnunload = editor.onunload.bind(editor);
                editor.onunload = () => {
                    originalOnunload();
                    const idx = this.editorList.indexOf(editor);
                    if (idx !== -1) this.editorList.splice(idx, 1);
                };
                return editor;
            },

            renderMarkdownToContainer: (
                container: HTMLElement,
                text: string,
            ) => {
                const comp = new Component();
                comp.load();
                container.empty();
                container.addClass("content");
                void MarkdownRenderer.render(
                    services.app,
                    text,
                    container,
                    "",
                    comp,
                );
                this.rendererList.push(comp);
                return {
                    unload: () => {
                        comp.unload();
                        const idx = this.rendererList.indexOf(comp);
                        if (idx !== -1) this.rendererList.splice(idx, 1);
                    },
                };
            },
        };
    }

    async connect() {
        if (this.permanentlyDisposed) return;
        if (this._state !== "idle" && this._state !== "disposed") return;
        this._state = "connecting";

        const generation = ++this.connectGeneration;
        /** True once `reconnect()` has started a newer attempt. */
        const superseded = () => generation !== this.connectGeneration;

        let resolveReady: () => void = () => {};
        const readyPromise = new Promise<void>((resolve) => {
            resolveReady = resolve;
            this.readyPromiseResolver = resolveReady;
        });

        // Create iframe. A fresh element per connect, so `iframeLoadCount`
        // counts loads of THIS element only.
        this.iframeLoadCount = 0;
        const doc = this.container.ownerDocument; // Get the document of the container
        // The container's owner document is already popout-safe, and the
        // iframe must remain detached until it is fully configured below.
        this.iframe = doc.createElement("iframe");
        this.iframe.id = "zotero-reader-iframe";
        this.iframe.setCssStyles({
            width: "100%",
            height: "100%",
            border: "none",
        });
        const src = getBlobUrls()["reader.html"]!;

        if (Platform.isAndroidApp) {
            // `src` is a `blob:` URL built by the asset inliner, not a network
            // address. `requestUrl` only speaks http(s) and cannot read one.
            const srcdoc = await doc.win.fetch(src).then((res) => res.text());
            this.iframe.srcdoc = srcdoc;
        } else {
            this.iframe.src = src;
        }

        // Sandbox as before (same-origin required for direct access)
        this.iframe.sandbox.add("allow-scripts");
        this.iframe.sandbox.add("allow-same-origin");
        this.iframe.sandbox.add("allow-forms");

        this.iframe.onload = () => {
            this.iframeLoadCount++;

            // Apply Obsidian color-scheme classes based on setting
            const scheme = services.settings.readerColorScheme;
            const iframeDoc = this.iframe?.contentDocument;
            if (iframeDoc) {
                // "obsidian"/"obsidian-theme" detect from the parent realm.
                const parentBody =
                    this.iframe?.contentWindow?.parent?.document.body;
                const isDark =
                    resolveEffectiveColorScheme(scheme, parentBody) === "dark";
                iframeDoc.documentElement.classList.toggle(
                    "obsidian-theme-dark",
                    isDark,
                );
                iframeDoc.documentElement.classList.toggle(
                    "obsidian-theme-light",
                    !isDark,
                );
                if (scheme === "obsidian-theme") {
                    iframeDoc.documentElement.setAttribute(
                        "data-obsidian-theme",
                        "",
                    );
                }
            }

            // A second load on the same element means Obsidian reparented the
            // panel (split / pop-out) and the browser replaced the child realm.
            // The old `child` reference and, crucially, penpal's WindowMessenger
            // are both bound to a Window that no longer exists — penpal drops
            // any message whose source is not the exact `remoteWindow` it was
            // constructed with, so the connection cannot be re-pointed. Tearing
            // down and rebuilding is the only recovery.
            //
            // Counting loads rather than inspecting `_state`/`_readerOpts` makes
            // this independent of whether the child's handshake happened to beat
            // the `load` event, and it recovers reloads that land before the
            // first `initReader` too.
            if (this.iframeLoadCount > 1 && !superseded()) {
                services.logService.warn(
                    "Iframe reloaded unexpectedly, triggering reconnection",
                    "IframeReaderBridge",
                );
                // Deferred so the reconnect never runs inside the load handler.
                if (this.reconnectTimer !== null) return;
                this.reconnectTimer = window.setTimeout(() => {
                    this.reconnectTimer = null;
                    if (superseded() || this.permanentlyDisposed) return;
                    void this.reconnect().catch((e: unknown) => {
                        services.logService.error(
                            "Reconnection after iframe reload failed",
                            "IframeReaderBridge",
                            e,
                        );
                    });
                }, 0);
            }
        };

        // Attach first to get a contentWindow
        this.container.replaceChildren(this.iframe);

        const messenger = new WindowMessenger({
            remoteWindow: this.iframe.contentWindow!,
            allowedOrigins: ["*"],
        });

        const conn = connect({
            messenger,
            methods: {
                shakehand: async () => {
                    if (this.iframe?.contentWindow) {
                        this.token = this.makeToken();
                        const parentAPI = this.buildParentAPI();

                        const register = async (
                            childAPI: ChildAPI,
                            t: string,
                        ) => {
                            if (t !== this.token)
                                throw new Error("Bridge token mismatch");
                            this.child = childAPI;
                            this._state = "bridge-ready";

                            // Drain after bridge ready queued calls
                            const tasks = [...this.afterBridgeReadyQueue];
                            this.afterBridgeReadyQueue.length = 0;
                            for (const t of tasks) await t();
                            if (this.readyPromiseResolver)
                                this.readyPromiseResolver();
                            return { ok: true };
                        };

                        const _bridge: DirectBridgeBootstrap = () => ({
                            token: this.token!,
                            parent: parentAPI,
                            register,
                        });
                        // Make it non-enumerable & configurable (child can delete after use)
                        Object.defineProperty(
                            this.iframe.contentWindow,
                            "__OBSIDIAN_BRIDGE__",
                            {
                                value: _bridge,
                                enumerable: false,
                                writable: false,
                                configurable: true,
                            },
                        );
                    }
                },
            },
        });
        this.connection = conn;

        try {
            // Wait for the child to set up its penpal connection.
            await this.waitWithTimeout(
                conn.promise,
                this.connectTimeoutMs,
                "Child connect timeout",
            );
            if (superseded()) return;

            // Then wait until the direct child API has registered.
            await this.waitWithTimeout(
                readyPromise,
                this.connectTimeoutMs,
                "Child connect timeout",
            );
        } catch (e) {
            if (superseded()) return;
            await this.disconnect();
            throw e;
        } finally {
            if (this.readyPromiseResolver === resolveReady) {
                this.readyPromiseResolver = null;
            }
        }
        // `dispose()` resolves the ready promise so a superseded connect unwinds
        // here immediately, instead of hanging until its timeout rejects.
        if (superseded()) return;

        // Replay the document into the fresh iframe. Only reachable on a
        // reconnect: on a first connect `_readerOpts` is still unset, because
        // the view awaits `connect()` before calling `initReader`.
        //
        // The `reader-ready` check covers the other order — if a caller does
        // call `initReader` while we are still connecting, the bridge-ready
        // queue has already served it by now, and replaying would load the
        // document a second time.
        //
        // Read through the getter: control-flow analysis still has `_state`
        // narrowed to the `"connecting"` assigned at the top of this method,
        // because the mutation happens inside the `register` callback.
        if (
            this._readerOpts &&
            this.state !== "reader-ready" &&
            !this.readerInitPending
        ) {
            // Update annotation json
            let newAnnotationJson: AnnotationJSON[] = [];

            if (this.localDataManager) {
                newAnnotationJson = this.localDataManager.getAllAnnotations();
            }
            if (superseded()) return;

            // `_readerOpts` carries the view state as of the last
            // `updateReaderOpts()` — the owning view refreshes it on every
            // `viewStateChanged`, so the reader comes back where the user left
            // it rather than where the file was first opened.
            const newReaderOpts: CreateReaderOptions = {
                ...this._readerOpts,
                annotations: newAnnotationJson,
            };

            await this.initReader(newReaderOpts);
        }
    }

    /**
     * Merge a patch into the cached reader options used to replay the document
     * after an unexpected iframe reload.
     *
     * The view calls this from its `viewStateChanged` handler. Without it the
     * cache keeps the snapshot taken when the file was opened, and a panel split
     * or pop-out would scroll the reader back to that position.
     *
     * A no-op before the first `initReader` — there is nothing to replay yet,
     * and the view reads the live state from `ViewStateService` in that window
     * anyway.
     */
    updateReaderOpts(patch: Partial<CreateReaderOptions>) {
        if (!this._readerOpts) return;
        this._readerOpts = { ...this._readerOpts, ...patch };
    }

    private runAfterBridgeReady(fn: () => Promise<void>) {
        if (this._state === "bridge-ready" || this._state === "reader-ready")
            return fn();
        if (this._state === "connecting") {
            this.afterBridgeReadyQueue.push(fn);
            return Promise.resolve();
        }
        return Promise.reject(
            new Error(`Bridge not ready (state=${this._state})`),
        );
    }

    private runAfterReaderReady(fn: () => Promise<void>) {
        if (this._state === "reader-ready") return fn();
        if (this._state === "connecting" || this._state === "bridge-ready") {
            this.afterReaderReadyQueue.push(fn);
            return Promise.resolve();
        }
        return Promise.reject(
            new Error(`Bridge not ready (state=${this._state})`),
        );
    }

    initReader(opts: CreateReaderOptions) {
        this._readerOpts = opts;
        this.readerInitPending = true;
        return this.runAfterBridgeReady(async () => {
            try {
                await this.child!.initReader(opts);
                this._state = "reader-ready";

                // Drain after reader ready queued calls
                const tasks = [...this.afterReaderReadyQueue];
                this.afterReaderReadyQueue.length = 0;
                for (const t of tasks) await t();
            } finally {
                this.readerInitPending = false;
            }
        });
    }

    setColorScheme(colorScheme: ColorScheme) {
        return this.runAfterBridgeReady(async () => {
            await this.child!.setColorScheme(colorScheme);
        });
    }

    addAnnotation(annotation: AnnotationJSON) {
        return this.runAfterReaderReady(async () => {
            await this.child!.addAnnotation(annotation);
        });
    }

    refreshAnnotations(annotations: AnnotationJSON[]) {
        return this.runAfterReaderReady(async () => {
            await this.child!.refreshAnnotations(annotations);
        });
    }

    navigate(navigationInfo: ReaderNavigation) {
        return this.runAfterReaderReady(async () => {
            await this.child!.navigate(navigationInfo);
        });
    }

    private disconnect(): Promise<void> {
        if (this.disconnectPromise) return this.disconnectPromise;

        this.disconnectPromise = (async () => {
            if (
                this._state === "disposed" &&
                !this.iframe &&
                !this.connection &&
                !this.child
            ) {
                return;
            }

            this._state = "disposing";
            ++this.connectGeneration;

            this.editorList.forEach((editor) => editor.onunload());
            this.editorList.length = 0;
            this.rendererList.forEach((comp) => comp.unload());
            this.rendererList.length = 0;

            if (this.reconnectTimer !== null) {
                window.clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }

            const releasePendingConnect = this.readyPromiseResolver;
            this.readyPromiseResolver = null;
            releasePendingConnect?.();

            const child = this.child;
            const connection = this.connection;
            const iframe = this.iframe;
            if (iframe) iframe.onload = null;

            try {
                if (child) {
                    await this.waitWithTimeout(
                        child.destroy(),
                        this.childDestroyTimeoutMs,
                        "Reader child destroy timeout",
                    );
                }
            } catch (e) {
                services.logService.warn(
                    "Reader child cleanup did not complete cleanly",
                    "IframeReaderBridge",
                    e,
                );
            } finally {
                connection?.destroy();
                if (this.connection === connection) this.connection = null;

                try {
                    if (iframe?.contentWindow) {
                        delete (iframe.contentWindow as BridgeChildWindow)
                            .__OBSIDIAN_BRIDGE__;
                    }
                } catch {
                    // The browsing context may already have been replaced by
                    // Obsidian reparenting. All local references are still
                    // dropped below.
                }

                if (this.child === child) this.child = undefined;
                iframe?.remove();
                if (this.iframe === iframe) this.iframe = null;
                this.token = null;
                this.afterBridgeReadyQueue.length = 0;
                this.afterReaderReadyQueue.length = 0;
                this.readerInitPending = false;
                this._state = "disposed";
            }
        })().finally(() => {
            this.disconnectPromise = null;
        });

        return this.disconnectPromise;
    }

    async dispose() {
        this.permanentlyDisposed = true;
        await this.disconnect();

        // Final close only. A reconnect deliberately keeps these so the new
        // iframe can replay the document and retain the view's subscriptions.
        this._readerOpts = undefined;
        this.typedListeners.clear();
        this.localAttachment = undefined;
        this.localDataManager = undefined;
    }

    /**
     * Rebuild the iframe and the penpal connection from scratch, keeping the
     * cached reader options so the document is replayed.
     *
     * Concurrent callers share one attempt: a split immediately followed by a
     * drag-out fires two `load` events, and starting two `connect()`s would
     * leave the first orphaned on a detached iframe.
     */
    reconnect(): Promise<void> {
        if (this.permanentlyDisposed) return Promise.resolve();
        if (this.reconnectPromise) return this.reconnectPromise;
        this.reconnectPromise = (async () => {
            try {
                await this.disconnect();
                if (!this.permanentlyDisposed) await this.connect();
            } finally {
                this.reconnectPromise = null;
            }
        })();
        return this.reconnectPromise;
    }

    public get state(): BridgeState {
        return this._state;
    }
}
