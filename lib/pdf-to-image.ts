"use client";

export interface PdfRenderResult {
  file: File;
  pageCount: number;
  renderedPages: number;
}

export function isPdfFile(file: File): boolean {
  return (
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}

/**
 * Renders the first `maxPages` pages of a PDF (e-invoice, hotel bill, or HK bank eStatement)
 * onto a single vertically stitched WebP image File so it flows directly into the existing
 * image compression + OCR pipeline with zero server PDF dependencies.
 */
export async function renderPdfToImageFile(
  pdfFile: File,
  options?: { maxPages?: number; targetWidth?: number }
): Promise<PdfRenderResult> {
  const maxPages = options?.maxPages ?? 2;
  const targetWidth = options?.targetWidth ?? 1280;

  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const arrayBuffer = await pdfFile.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;

  try {
  if (pdf.numPages > maxPages) throw new Error("Multi-page PDF: use Statement Import for every page, or split a multi-page receipt into individual receipts.");
  const renderedPages = pdf.numPages;
  const pageCanvases: HTMLCanvasElement[] = [];
  let totalHeight = 0;
  let maxCanvasWidth = 0;

  for (let p = 1; p <= renderedPages; p++) {
    const page = await pdf.getPage(p);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.2, targetWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    pageCanvases.push(canvas);
    totalHeight += canvas.height;
    maxCanvasWidth = Math.max(maxCanvasWidth, canvas.width);
  }

  const stitched = document.createElement("canvas");
  stitched.width = maxCanvasWidth;
  stitched.height = totalHeight;
  const sCtx = stitched.getContext("2d");
  if (!sCtx) throw new Error("Canvas 2D context unavailable.");

  sCtx.fillStyle = "#ffffff";
  sCtx.fillRect(0, 0, stitched.width, stitched.height);

  let y = 0;
  for (const c of pageCanvases) {
    sCtx.drawImage(c, 0, y);
    y += c.height;
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    stitched.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Failed to encode PDF page image."))),
      "image/webp",
      0.86
    );
  });

  const baseName = pdfFile.name.replace(/\.pdf$/i, "");
  const outFile = new File([blob], `${baseName}.webp`, { type: "image/webp" });

  return {
    file: outFile,
    pageCount: pdf.numPages,
    renderedPages,
  };
  } finally { await loadingTask.destroy(); }
}
