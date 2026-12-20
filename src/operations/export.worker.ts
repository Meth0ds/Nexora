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
self.onmessage = async ({ data }: MessageEvent<ExportJob>) => {
  const read = (id: string) =>
    new Promise<ArrayBuffer>((resolve, reject) => {
      self.onmessage = ({ data }) =>
        data.error ? reject(new Error(data.error)) : resolve(data.content);
      postMessage({ id });
    });
  try {
    const bytes = new Uint8Array(await build(data, read));
    postMessage({ bytes: bytes.buffer }, { transfer: [bytes.buffer] });
  } catch (e) {
    postMessage({
      error: e instanceof Error ? e.message : "No se pudo preparar el archivo.",
    });
  }
};
