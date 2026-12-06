/**
 * Compresses large mobile camera photos to JPEG in the browser before uploading.
 * Keeps uploads fast on 4G and well within Cloudflare Worker / D1 / R2 free-tier limits.
 */
export async function compressImageForUpload(
  file: File,
  maxWidth = 1600,
  quality = 0.85,
): Promise<File> {
  if (!file.type.startsWith("image/") || file.size < 180 * 1024) {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return file;
    }

    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "upload";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    // Fallback to original file if browser cannot decode bitmap
    return file;
  }
}
