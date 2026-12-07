// Harness stub: area snapshots are not written anywhere; calls are counted.

export const savedImages: Array<{ key: string; bytes: number }> = [];

export async function saveAnnotationImage(
    imageDataUrl: string,
    key: string,
): Promise<void> {
    savedImages.push({ key, bytes: imageDataUrl.length });
}
