import type { ExportJob } from "./export-job";
// A single outstanding read keeps attachment payloads out of the webview heap.
export function generate(
  job: ExportJob,
  read: (id: string) => Promise<ArrayBuffer>,
  signal: AbortSignal,
) {
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    const worker = new Worker(new URL("../report.worker", import.meta.url), {
      type: "module",
    });
    const stop = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const fail = (e: unknown) => {
      stop();
      reject(e);
    };
    const abort = () => fail(new Error("Operación cancelada."));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = async ({ data }) => {
      if (data.id) {
        try {
          const content = await read(data.id);
          if (!signal.aborted) worker.postMessage({ content }, [content]);
        } catch (e) {
          fail(e);
        }
      } else if (data.bytes) {
        stop();
        resolve(new Uint8Array(data.bytes as ArrayBuffer));
      } else fail(new Error(data.error || "No se pudo generar el archivo."));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      fail(new Error(e.message || "No se pudo cargar el generador."));
    };
    worker.onmessageerror = () =>
      fail(new Error("No se pudo recibir el documento."));
    try {
      worker.postMessage({ documents: job });
    } catch (e) {
      fail(e);
    }
  });
}
