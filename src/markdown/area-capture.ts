/**
 * Region snapshot for area annotations: the exact screen pixels of a
 * (visible) client-rect region, via Electron's `webContents.capturePage`.
 *
 * A snapshot is taken once, when the area is drawn or moved — the region is
 * on screen at that moment by construction, so this is a single capture of
 * a single visible rect: no scrolling, no stitching, nothing to regenerate
 * later. Like Zotero's image annotations, the PNG is what the annotation
 * keeps.
 *
 * The plugin's own chrome (overlay marks, popups) is hidden for the capture
 * instant through `body.zr-capturing`; every failure returns a short reason
 * instead of a silently blank image.
 */

import { zrWarn } from "./annotation-shared";

export interface CaptureRegion {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type CaptureResult =
    | { ok: true; dataUrl: string }
    | { ok: false; reason: string };

/* ---------- Electron access (desktop only, via the target window) ---------- */

interface NativeImageLike {
    isEmpty(): boolean;
    getSize(): { width: number; height: number };
    resize(options: {
        width?: number;
        height?: number;
        quality?: string;
    }): NativeImageLike;
    toDataURL(): string;
}

interface WebContentsLike {
    getZoomFactor?: () => number;
    capturePage(
        rect: { x: number; y: number; width: number; height: number },
        callback?: (image: NativeImageLike) => void,
    ): Promise<NativeImageLike> | unknown;
}

/** Roughly 4 MP — thumbnails never need more; keeps PNG encoding fast. */
const MAX_PIXELS = 4_000_000;

function resolveWebContents(win: Window): WebContentsLike | null {
    const target = win as Window & {
        electron?: { remote?: { getCurrentWebContents?: () => WebContentsLike } };
        require?: (id: string) => {
            remote?: { getCurrentWebContents?: () => WebContentsLike };
        };
    };
    try {
        const remote =
            target.electron?.remote ?? target.require?.("electron")?.remote;
        return remote?.getCurrentWebContents?.() ?? null;
    } catch {
        return null;
    }
}

/** `capturePage` across API shapes: promise overload and legacy callback. */
function capturePage(
    wc: WebContentsLike,
    rect: CaptureRegion,
    win: Window,
): Promise<NativeImageLike> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const done = (error: unknown, image: NativeImageLike | null): void => {
            if (settled) return;
            settled = true;
            if (error || !image) {
                reject(error instanceof Error ? error : new Error(String(error)));
            } else {
                resolve(image);
            }
        };
        const isImage = (value: unknown): value is NativeImageLike =>
            !!value && typeof (value as NativeImageLike).toDataURL === "function";
        try {
            const returned = wc.capturePage(rect, ((a: unknown, b: unknown) => {
                // Legacy callbacks receive (image); modern ones (error, image).
                if (isImage(b)) done(a as Error | null, b);
                else if (isImage(a)) done(null, a);
                else done(a as Error | null, null);
            }) as (image: NativeImageLike) => void);
            const promise = returned as Promise<NativeImageLike> | undefined;
            if (promise && typeof promise.then === "function") {
                promise.then((image) => done(null, image), (error) => done(error, null));
            }
        } catch (error) {
            done(error, null);
        }
        // A hung native call must not hang the caller.
        win.setTimeout(() => done(new Error("capturePage timed out"), null), 10_000);
    });
}

/** Two animation frames, capped — rAF never fires in a hidden window. */
function settlePaint(win: Window): Promise<void> {
    return new Promise((resolve) => {
        let done = false;
        const finish = (): void => {
            if (!done) {
                done = true;
                resolve();
            }
        };
        win.requestAnimationFrame(() => win.requestAnimationFrame(finish));
        win.setTimeout(finish, 300);
    });
}

function boundedDataUrl(image: NativeImageLike): string {
    let current = image;
    const shrink = (): void => {
        const { width, height } = current.getSize();
        current = current.resize({
            width: Math.max(1, Math.round(width / 1.25)),
            height: Math.max(1, Math.round(height / 1.25)),
            quality: "good",
        });
    };
    const { width, height } = current.getSize();
    const pixels = width * height;
    if (pixels > MAX_PIXELS) {
        const scale = Math.sqrt(MAX_PIXELS / pixels);
        current = current.resize({
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale)),
            quality: "good",
        });
    }
    let dataUrl = current.toDataURL();
    for (let attempts = 0; dataUrl.length > 2_000_000 && attempts < 4; attempts++) {
        shrink();
        dataUrl = current.toDataURL();
    }
    return dataUrl;
}

/**
 * Capture a visible client-rect region of `win` as a PNG data URL. The
 * plugin's overlay marks and popups are hidden while the pixels are read.
 */
export async function captureRegion(
    win: Window,
    region: CaptureRegion,
): Promise<CaptureResult> {
    if (region.width < 1 || region.height < 1) {
        return { ok: false, reason: "区域尺寸无效" };
    }
    const wc = resolveWebContents(win);
    if (!wc) {
        return { ok: false, reason: "当前环境不支持区域截图（仅桌面端）" };
    }
    let zoom = 1;
    try {
        zoom = wc.getZoomFactor?.() ?? 1;
    } catch {
        zoom = 1;
    }
    if (!Number.isFinite(zoom) || zoom <= 0) zoom = 1;

    const body = win.document.body;
    body.classList.add("zr-capturing");
    try {
        await settlePaint(win);
        // capturePage works in unzoomed device pixels.
        const rect: CaptureRegion = {
            x: Math.round(region.x / zoom),
            y: Math.round(region.y / zoom),
            width: Math.max(1, Math.round(region.width / zoom)),
            height: Math.max(1, Math.round(region.height / zoom)),
        };
        const image = await capturePage(wc, rect, win);
        if (image.isEmpty()) {
            return { ok: false, reason: "截图内容为空" };
        }
        return { ok: true, dataUrl: boundedDataUrl(image) };
    } catch (error) {
        zrWarn("area capture failed:", error);
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    } finally {
        body.classList.remove("zr-capturing");
    }
}
