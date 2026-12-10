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

addEventListener("message", async ({ data }: MessageEvent<ReportJob>) => {
  try {
    let bytes: Uint8Array;
    if ("comparison" in data) {
      if (data.format === "pdf") {
        const { generateComparisonPdf } = await import("./reportDocument");
        bytes = new Uint8Array(await (await generateComparisonPdf(data.comparison)).arrayBuffer());
      } else {
        const { generateComparisonData } = await import("./report-data");
        bytes = await generateComparisonData(data.comparison, data.format);
      }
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
