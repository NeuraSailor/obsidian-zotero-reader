import { services } from "services/services";
import { checkFile, deleteFile, saveBinaryFile } from "utils/file";

/**
 * Main-thread replacement for ZotFlow's worker-side `localNote` image
 * operations: image/ink annotations are exported as PNG files under the
 * configured folder (default `Source/Images`), named by annotation ID.
 */

/** Decode a `data:image/png;base64,...` URI into raw bytes. */
function base64ToBytes(dataUri: string): Uint8Array {
    const base64 = dataUri.split(",")[1]!;
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
}

function imagePath(annotationKey: string): string {
    const folder = services.settings.annotationImageFolder.replace(
        /\/$/,
        "",
    );
    return `${folder}/${annotationKey}.png`;
}

/** Persist an annotation image (data URI) as `<folder>/<annotationID>.png`. */
export async function saveAnnotationImage(
    image: string,
    annotationKey: string,
): Promise<void> {
    const bytes = base64ToBytes(image);
    await saveBinaryFile(
        services.app,
        imagePath(annotationKey),
        bytes.buffer as ArrayBuffer,
    );
}

/** Delete the exported PNG for an annotation, if present. */
export async function deleteAnnotationImage(
    annotationKey: string,
): Promise<void> {
    const path = imagePath(annotationKey);
    const exists = await checkFile(services.app, path);
    if (exists.exists) {
        await deleteFile(services.app, path);
    }
}
