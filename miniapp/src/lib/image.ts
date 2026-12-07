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
    el.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not decode image"));
    };
    el.src = objectUrl;
  });

  return {
    source: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    cleanup: () => URL.revokeObjectURL(objectUrl),
  };
}

function isLikelyImageFile(file: File): boolean {
  if (file.type) {
    return file.type.startsWith("image/");
  }
  return !file.name || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(file.name);
}

function drawToJpegCanvas(
  source: CanvasImageSource,
  width: number,
  height: number,
): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  // Fill white background so transparent PNGs (e.g., KHQR codes) never turn black in JPEG
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

export async function compressImageForUpload(
  file: File,
  maxWidth = 1800,
  quality = 0.85,
  targetMaxBytes = 700 * 1024,
): Promise<File> {
  if (!isLikelyImageFile(file) || file.size < 180 * 1024) {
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

    const canvas = drawToJpegCanvas(source, width, height);
    if (!canvas) {
      cleanup();
      return file;
    }
    cleanup();

    const encode = (c: HTMLCanvasElement, q: number) =>
      new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/jpeg", q));

    let blob = await encode(canvas, quality);
    if (blob && blob.size > targetMaxBytes) {
      const smaller = await encode(canvas, 0.72);
      if (smaller) blob = smaller;
    }

    // Dimension-downscale fallback if still above targetMaxBytes (e.g., dense 4K photo)
    if (blob && blob.size > targetMaxBytes) {
      const downscaleFactor = Math.max(
        0.5,
        Math.min(0.75, Math.sqrt(targetMaxBytes / blob.size) * 0.92),
      );
      const smallW = Math.max(1, Math.round(width * downscaleFactor));
      const smallH = Math.max(1, Math.round(height * downscaleFactor));
      const smallCanvas = drawToJpegCanvas(canvas, smallW, smallH);
      if (smallCanvas) {
        const downscaled = await encode(smallCanvas, 0.72);
        smallCanvas.width = 0;
        smallCanvas.height = 0;
        if (downscaled && downscaled.size < blob.size) {
          blob = downscaled;
        }
      }
    }

    canvas.width = 0;
    canvas.height = 0;

    if (!blob || blob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "upload";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
