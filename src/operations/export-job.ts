import { archive, reportBytes, type Format, type Options } from "./export";
import { table } from "./reports";
import type { FileInfo, Row } from "./model";

export interface ExportJob {
  options: Omit<Options, "cancel">;
  format: Format | "zip";
  title: string;
  report: number;
  columns: string[];
  rows: Row[];
  files: FileInfo[];
  onlyFiles: boolean;
}
export async function build(
  job: ExportJob,
  read: (id: string) => Promise<ArrayBuffer>,
) {
  const options = { ...job.options, cancel: () => {} };
  if (job.format === "zip")
    return archive(options, job.rows, job.files, read, job.onlyFiles);
  return reportBytes(
    job.format,
    job.title,
    table(job.report, options.s, job.rows, job.columns),
    options,
  );
}

/** Build a document inside the report worker, asking the page for one attachment at a time. */
export function buildInWorker(job: ExportJob) {
  return build(
    job,
    (id) =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        addEventListener(
          "message",
          ({
            data,
          }: MessageEvent<{ content?: ArrayBuffer; error?: string }>) =>
            data.content
              ? resolve(data.content)
              : reject(new Error(data.error ?? "Falta un comprobante.")),
          { once: true },
        );
        postMessage({ id });
      }),
  );
}
