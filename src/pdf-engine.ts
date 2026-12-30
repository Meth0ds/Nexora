import type { PDFDocumentLoadingTask } from "pdfjs-dist";

export type PdfEngine = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

/** Loads PDF.js on demand with the resources bundled in the application. */
export async function pdfEngine(): Promise<PdfEngine> {
  const engine = await import("pdfjs-dist/legacy/build/pdf.mjs");
  engine.GlobalWorkerOptions.workerSrc = "/pdf-preview/pdf.worker.min.mjs";
  return engine;
}

/** `external` limits the images of files that Nexora did not generate. */
export function openPdf(
  engine: PdfEngine,
  data: Uint8Array,
  external: boolean,
): PDFDocumentLoadingTask {
  return engine.getDocument({
    data,
    disableFontFace: true,
    disableWorkerRendering: true,
    standardFontDataUrl: new URL(
      "/pdf-preview/standard-fonts/",
      document.baseURI,
    ).href,
    useWasm: false,
    ...(external ? { maxImageSize: 16_000_000 } : {}),
  });
}
