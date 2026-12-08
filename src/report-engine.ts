import type { ReportJob } from "./report.worker";

/** A job owns its worker: a slow PDF cannot delay a CSV/XLSX export or the UI. */
export function renderReport(
  job: ReportJob,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Generación cancelada.", "AbortError"));
      return;
    }
    const worker = new Worker(new URL("./report.worker", import.meta.url), {
      type: "module",
    });
    const abort = () => {
      finish();
      reject(new DOMException("Generación cancelada.", "AbortError"));
    };
    const finish = () => {
      signal?.removeEventListener("abort", abort);
      worker.terminate();
    };
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({
      data,
    }: MessageEvent<{ bytes?: ArrayBuffer; error?: string }>) => {
      finish();
      if (data.error || !data.bytes)
        reject(new Error(data.error ?? "No se ha generado el documento."));
      else resolve(new Uint8Array(data.bytes));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish();
      reject(
        new Error(
          event.message || "No se ha podido iniciar el motor de informes.",
        ),
      );
    };
    worker.onmessageerror = () => {
      finish();
      reject(new Error("No se ha podido recibir el documento generado."));
    };
    try {
      worker.postMessage(job);
    } catch (error) {
      finish();
      reject(error);
    }
  });
}
