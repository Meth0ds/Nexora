/// <reference lib="webworker" />
import type { Book } from "./types";
import type { ReportOptions } from "./report-model";
import type { ComparisonDocument } from "./comparison-model";

type FileFormat = "pdf" | "csv" | "xlsx";
export type ReportJob = {
  snapshot: Book;
  options: ReportOptions;
  format: FileFormat;
} | { comparison: ComparisonDocument; format: FileFormat };
type PagedJob = Extract<ReportJob, { snapshot: Book }> & { pages: MessagePort; chunks: number };

addEventListener("message", async ({ data }: MessageEvent<ReportJob | PagedJob>) => {
  try {
    let bytes: Uint8Array;
    if ("comparison" in data) {
      if (data.format === "pdf") {
        const { generateComparisonPdf } = await import("./reportDocument");
        bytes = new Uint8Array(await (await generateComparisonPdf(data.comparison)).arrayBuffer());
      } else {
        const { generateComparisonData } = await import("./comparison-export");
        bytes = await generateComparisonData(data.comparison, data.format);
      }
    } else if ("pages" in data) {
      const read = (index: number) => new Promise<Book["entries"]>((resolve, reject) => {
        data.pages.onmessage = ({ data: result }: MessageEvent<{ entries?: Book["entries"]; error?: string }>) =>
          result.entries ? resolve(result.entries) : reject(new Error(result.error ?? "Falta un bloque del informe."));
        data.pages.postMessage(index);
      });
      if (data.format === "pdf") {
        const { generatePagedPdf } = await import("./reportDocument");
        bytes = new Uint8Array(await (await generatePagedPdf(data.snapshot, data.options, data.chunks, read)).arrayBuffer());
      } else {
        const { generateXlsx, pagedCsv } = await import("./report-data");
        if (data.format === "xlsx") {
          const entries: Book["entries"] = [];
          for (let index = 0; index < data.chunks; index++)
            for (const entry of await read(index)) entries.push(entry);
          bytes = await generateXlsx({ ...data.snapshot, entries }, data.options);
        } else {
          const blocks: BlobPart[] = [];
          for await (const block of pagedCsv(data.snapshot, data.options, data.chunks, read))
            blocks.push(block);
          bytes = new Uint8Array(await new Blob(blocks).arrayBuffer());
        }
      }
      data.pages.close();
    } else if (data.format === "pdf") {
      const { generatePdf } = await import("./reportDocument");
      bytes = new Uint8Array(
        await (await generatePdf(data.snapshot, data.options)).arrayBuffer(),
      );
    } else {
      const renderer = await import("./report-data");
      bytes =
        data.format === "csv"
          ? renderer.generateCsv(data.snapshot, data.options)
          : await renderer.generateXlsx(data.snapshot, data.options);
    }
    postMessage({ bytes: bytes.buffer }, [bytes.buffer]);
  } catch (error) {
    postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
