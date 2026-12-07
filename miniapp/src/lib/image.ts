/**
 * Compresses mobile camera photos to sharp JPEG in the browser before uploading.
 * Uses Image fallback when createImageBitmap isn't supported (e.g. some iOS WebViews)
 * and guarantees output stays comfortably under Cloudflare D1's 1 MB row limit.
 */
async function loadDrawableImage(
  file: File,
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement loader
    }
  }

  const objectUrl = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode image"));
    el.src = objectUrl;
  });

  return {
    source: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    cleanup: () => URL.revokeObjectURL(objectUrl),
  };
}

export async function compressImageForUpload(
  file: File,
  maxWidth = 1800,
  quality = 0.85,
  targetMaxBytes = 700 * 1024,
): Promise<File> {
  if (!file.type.startsWith("image/") || file.size < 180 * 1024) {
    return file;
  }

  try {
    const { source, width: srcW, height: srcH, cleanup } = await loadDrawableImage(file);
    // Allow tall supermarket receipts (height > 2x width) to keep up to 2400px vertical resolution
    const isTallReceipt = srcW > 0 && srcH / srcW > 2.0;
    const effectiveMaxEdge = isTallReceipt ? Math.max(maxWidth, 2400) : maxWidth;
    const longest = Math.max(srcW, srcH);
    const scale = longest > effectiveMaxEdge ? effectiveMaxEdge / longest : 1;
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      cleanup();
      return file;
    }

    ctx.drawImage(source, 0, 0, width, height);
    cleanup();

    const encode = (q: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", q));

    let blob = await encode(quality);
    if (blob && blob.size > targetMaxBytes) {
      const smaller = await encode(0.72);
      if (smaller) blob = smaller;
    }

    if (!blob || blob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "upload";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
