import type { ReportJob } from "./report.worker";
import type { EntryView } from "./types";

/** A job owns its worker: a slow PDF cannot delay a CSV/XLSX export or the UI. */
export function renderReport(
  job: ReportJob,
  signal?: AbortSignal,
  paging?: { chunks: number; read: (index: number) => Promise<EntryView[]> },
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Generación cancelada.", "AbortError"));
      return;
    }
    const worker = new Worker(new URL("./report.worker", import.meta.url), {
      type: "module",
    });
    const channel = paging ? new MessageChannel() : null;
    let active = true;
    const abort = () => {
      finish();
      reject(new DOMException("Generación cancelada.", "AbortError"));
    };
    const finish = () => {
      active = false;
      channel?.port1.close();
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
      if (channel && paging) {
        channel.port1.onmessage = async ({ data }: MessageEvent<number>) => {
          try {
            const entries = await paging.read(data);
            if (active) channel.port1.postMessage({ entries });
          } catch (error) {
            if (active)
              channel.port1.postMessage({
                error: error instanceof Error ? error.message : String(error),
              });
          }
        };
        worker.postMessage(
          { ...job, chunks: paging.chunks, pages: channel.port2 },
          [channel.port2],
        );
      } else {
        worker.postMessage(job);
      }
    } catch (error) {
      finish();
      reject(error);
    }
  });
}
