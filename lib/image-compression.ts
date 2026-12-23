export interface CompressedImage {
  blob: Blob;
  thumbnailBlob: Blob;
  dataUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: string;
}

/**
 * Compresses an image File/Blob via Canvas to maxWidth 1024 / maxHeight 1600 WebP,
 * and generates a lightweight 400px thumbnail Blob for fast list/drawer rendering.
 */
export async function compressReceiptImage(
  file: Blob,
  options: { maxWidth?: number; maxHeight?: number; quality?: number } = {}
): Promise<CompressedImage> {
  const maxWidth = options.maxWidth ?? 1024;
  const maxHeight = options.maxHeight ?? 1600;
  const quality = options.quality ?? 0.76;

  const img = await loadImageFromBlob(file);
  const scale = Math.min(
    img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1,
    img.naturalHeight > maxHeight ? maxHeight / img.naturalHeight : 1
  );
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const main = await renderCanvasBlob(img, width, height, quality);

  // 400px thumbnail (~20–30 KB)
  const thumbScale = img.naturalWidth > 400 ? 400 / img.naturalWidth : 1;
  const thumbW = Math.max(1, Math.round(img.naturalWidth * thumbScale));
  const thumbH = Math.max(1, Math.round(img.naturalHeight * thumbScale));
  const thumb = await renderCanvasBlob(img, thumbW, thumbH, 0.7);

  const dataUrl = await blobToDataUrl(main.blob);

  return {
    blob: main.blob,
    thumbnailBlob: thumb.blob,
    dataUrl,
    width,
    height,
    sizeBytes: main.blob.size,
    mimeType: main.blob.type || main.mimeType,
  };
}

async function renderCanvasBlob(
  img: HTMLImageElement,
  width: number,
  height: number,
  quality: number
): Promise<{ blob: Blob; mimeType: string }> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  let mimeType = "image/webp";
  let blob = await canvasToBlob(canvas, mimeType, quality);
  if (!blob || blob.type !== "image/webp") {
    mimeType = "image/jpeg";
    blob = await canvasToBlob(canvas, mimeType, quality);
  }
  if (!blob) throw new Error("Failed to compress image");
  return { blob, mimeType };
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to decode image"));
    };
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read compressed image"));
    reader.readAsDataURL(blob);
  });
}
