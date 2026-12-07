import { TFile } from "obsidian";
import { services } from "services/services";
import { readTextFile, saveTextFile, checkFile } from "utils/file";
import { getLocalSidecarPath } from "utils/utils";

import type { AnnotationJSON } from "types/zotero-reader";

/** Shape of the `.zf.json` sidecar file. */
interface SidecarData {
    version: number;
    annotations: AnnotationJSON[];
}

/** Current sidecar file format version. */
const SIDECAR_VERSION = 1;

/**
 * Manages all per-attachment data for local vault files opened in the reader:
 * annotations (in-memory cache + direct .zf.json file I/O).
 *
 * Annotation data is stored in a sidecar `.zf.json` file co-located with
 * the attachment (e.g., `Papers/myPaper.pdf` → `Papers/myPaper.zf.json`),
 * using the exact same format and layout as ZotFlow, so sidecars written by
 * either plugin are interchangeable.
 */
export class LocalDataManager {
    private annotationCache: Map<string, AnnotationJSON> = new Map();

    constructor(private localAttachmentFile: TFile) {}

    /* ================================================================ */
    /*  Annotations                                                    */
    /* ================================================================ */

    /**
     * Load annotations for this attachment from the sidecar `.zf.json`.
     * A missing sidecar simply yields an empty list.
     */
    async loadAnnotations(): Promise<AnnotationJSON[]> {
        try {
            const jsonPath = this.getJsonPath();
            const fileResult = await checkFile(services.app, jsonPath);

            if (fileResult.exists) {
                const content = await readTextFile(services.app, jsonPath);
                if (content) {
                    const parsed: unknown = JSON.parse(content);
                    const annotations = this.extractAnnotations(
                        parsed,
                        jsonPath,
                    );
                    if (annotations) {
                        this.rebuildCache(annotations);
                        return this.getAllAnnotations();
                    }
                }
            }

            this.rebuildCache([]);
            return this.getAllAnnotations();
        } catch (error) {
            services.logService.error(
                "Failed to load annotations",
                "LocalDataManager",
                error,
            );
            services.notificationService.notify("error", "无法加载批注。");
            return [];
        }
    }

    /** Get all cached annotations. */
    getAllAnnotations(): AnnotationJSON[] {
        return Array.from(this.annotationCache.values());
    }

    /** Get a single cached annotation by ID. */
    getAnnotation(id: string): AnnotationJSON | undefined {
        return this.annotationCache.get(id);
    }

    /** Get all unique tag names used across this attachment's annotations. */
    getAllTagNames(): string[] {
        const names = new Set<string>();
        for (const anno of this.annotationCache.values()) {
            for (const tag of anno.tags ?? []) {
                if (tag.name) names.add(tag.name);
            }
        }

        // For local tag suggestions, add the Obsidian-native tags as well
        const obsidianTags = services.app.metadataCache.getTags();
        for (const tag of Object.keys(obsidianTags)) {
            const tagName = tag.replace(/^#/, "").trim();
            if (!tagName) continue;
            names.add(tagName);
        }

        return Array.from(names).sort((a, b) =>
            a.localeCompare(b, undefined, { sensitivity: "accent" }),
        );
    }

    /** Save/update an annotation and persist to .zf.json. */
    async saveAnnotation(annotation: AnnotationJSON) {
        this.annotationCache.set(annotation.id, annotation);
        await this.persistAnnotations();
    }

    /** Save/update a batch of annotations with a single sidecar write. */
    async saveAnnotations(annotations: AnnotationJSON[]) {
        for (const annotation of annotations) {
            this.annotationCache.set(annotation.id, annotation);
        }
        await this.persistAnnotations();
    }

    /** Delete an annotation and persist to .zf.json. */
    async deleteAnnotation(annotationId: string) {
        this.annotationCache.delete(annotationId);
        await this.persistAnnotations();
    }

    /** Delete multiple annotations with a single sidecar write. */
    async deleteAnnotations(annotationIds: string[]) {
        for (const id of annotationIds) {
            this.annotationCache.delete(id);
        }
        await this.persistAnnotations();
    }

    /**
     * Replace the whole annotation set and persist in one write — the
     * native Markdown store owns its annotation objects and hands over the
     * complete list (removed ids disappear, hints stay in step).
     */
    async replaceAnnotations(annotations: AnnotationJSON[]) {
        this.rebuildCache(annotations);
        await this.persistAnnotations();
    }

    /* ================================================================ */
    /*  Private helpers                                                */
    /* ================================================================ */

    /**
     * Derive the sidecar JSON path from the attachment file.
     * Honors the `localSidecarFolder` setting; defaults to next-to-attachment.
     */
    private getJsonPath(): string {
        return getLocalSidecarPath(
            this.localAttachmentFile.path,
            services.settings.localSidecarFolder,
        );
    }

    /** Replace the in-memory cache with the given annotations. */
    private rebuildCache(annotations: AnnotationJSON[]) {
        this.annotationCache.clear();
        for (const anno of annotations) {
            this.annotationCache.set(anno.id, anno);
        }
    }

    /** Persist annotation cache to the sidecar `.zf.json` file. */
    private async persistAnnotations() {
        const allAnnotations = this.getAllAnnotations();

        try {
            await this.writeJsonFile(allAnnotations);
        } catch (err) {
            services.logService.error(
                "Failed to save annotations",
                "LocalDataManager",
                err,
            );
        }
    }

    /** Write structured sidecar data to the .zf.json file. */
    private async writeJsonFile(annotations: AnnotationJSON[]) {
        const jsonPath = this.getJsonPath();

        // Strip 'image' fields (base64 data)
        const cleanedAnnotations = annotations.map((anno) => {
            const { image, ...rest } = anno;
            return rest;
        });

        const data: SidecarData = {
            version: SIDECAR_VERSION,
            annotations: cleanedAnnotations,
        };

        let content = JSON.stringify(data, null, 2);

        // Compact numeric arrays (e.g. paths, rects) to take less space
        content = content.replace(/\[[\s\d.,-]+\]/g, (match) =>
            match.replace(/\s+/g, " "),
        );

        await saveTextFile(services.app, jsonPath, content);
    }

    /**
     * Extract annotations from parsed JSON.
     * Supports the structured envelope `{ version, annotations }` format.
     * Returns null if the shape is unrecognized.
     */
    private extractAnnotations(
        parsed: unknown,
        jsonPath: string,
    ): AnnotationJSON[] | null {
        // Structured envelope format: { version, annotations }
        if (
            parsed !== null &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            "annotations" in parsed
        ) {
            const data = parsed as SidecarData;
            if (Array.isArray(data.annotations)) {
                return data.annotations;
            }
        }

        services.logService.warn(
            `Unrecognized .zf.json format: ${jsonPath}`,
            "LocalDataManager",
        );
        return null;
    }
}
