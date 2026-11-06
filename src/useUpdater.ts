import { useCallback, useEffect, useRef, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { call, desktop } from "./api";
export type UpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "downloaded"
  | "backing_up"
  | "installing"
  | "error";
export interface UpdateStatus {
  phase: UpdatePhase;
  version: string;
  notes: string;
  received: number;
  total: number;
  error: string;
  checkedAt: string;
  backupPath: string;
}
const initial: UpdateStatus = {
  phase: "idle",
  version: "",
  notes: "",
  received: 0,
  total: 0,
  error: "",
  checkedAt: "",
  backupPath: "",
};
export function updateError(error: unknown): string {
  const text = String(error).replace(/^Error: /, "");
  if (/signature|pubkey|public key|minisign/i.test(text))
    return "No se ha podido verificar la firma de esta actualización. Se ha rechazado el paquete y no se ha instalado. Vuelve a comprobar la versión disponible.";
  if (/timeout|timed out/i.test(text))
    return "La conexión ha tardado demasiado. Comprueba Internet y vuelve a intentarlo. Puedes seguir usando Nexora.";
  if (/network|fetch|connect|dns|error sending request|offline/i.test(text))
    return "No se ha podido conectar con el servidor de actualizaciones. Comprueba Internet y vuelve a intentarlo. Tu libro sigue disponible.";
  return text;
}
export function useUpdater(autoCheck: boolean) {
  const [status, setStatus] = useState<UpdateStatus>(initial);
  const [currentVersion, setCurrentVersion] = useState("");
  const update = useRef<Update | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    if (desktop)
      import("@tauri-apps/api/app")
        .then((m) => m.getVersion())
        .then(setCurrentVersion)
        .catch(() => {});
    return () => {
      mounted.current = false;
    };
  }, []);
  const set = useCallback((value: Partial<UpdateStatus>) => {
    if (mounted.current) setStatus((old) => ({ ...old, ...value }));
  }, []);
  const log = useCallback((event: string, detail = "") => {
    if (desktop) void call("update_event", { event, detail }).catch(() => {});
  }, []);
  const check = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    set({ phase: "checking", error: "" });
    log("checking");
    try {
      if (!desktop || !(await call<boolean>("update_configured")))
        throw new Error(
          "El canal de actualizaciones no está configurado en esta instalación. Descarga el instalador desde Nexora-releases.",
        );
      if (update.current) {
        await update.current.close();
        update.current = null;
      }
      const { check } = await import("@tauri-apps/plugin-updater");
      const result = await check({ timeout: 10000 });
      update.current = result;
      set({
        phase: result ? "available" : "current",
        version: result?.version ?? "",
        notes: result?.body ?? "",
        received: 0,
        total: 0,
        checkedAt: new Date().toISOString(),
      });
      log(result ? "available" : "current", result?.version ?? "");
    } catch (error) {
      const message = updateError(error);
      set({ phase: "error", error: message });
      log("check_failed", message);
    } finally {
      running.current = false;
    }
  }, [set, log]);
  useEffect(() => {
    if (!autoCheck || !desktop) return;
    const timer = setTimeout(() => void check(), 2500);
    return () => clearTimeout(timer);
  }, [autoCheck, check]);
  const download = useCallback(async () => {
    if (running.current || !update.current) return;
    running.current = true;
    set({ phase: "downloading", error: "", received: 0, total: 0 });
    log("download_started", update.current.version);
    try {
      let received = 0;
      await update.current.download(
        (event) => {
          if (event.event === "Started")
            set({ total: event.data.contentLength ?? 0 });
          if (event.event === "Progress") {
            received += event.data.chunkLength;
            set({ received });
          }
        },
        { timeout: 120000 },
      );
      set({ phase: "downloaded" });
      log("download_verified", update.current.version);
    } catch (error) {
      const message = updateError(error);
      set({ phase: "error", error: message });
      log("download_failed", message);
    } finally {
      running.current = false;
    }
  }, [set, log]);
  const install = useCallback(async () => {
    if (running.current || !update.current) return;
    running.current = true;
    set({ phase: "backing_up", error: "" });
    log("backup_started");
    try {
      const path = await call<string>("prepare_update");
      set({ phase: "installing", backupPath: path });
      log("install_started", update.current.version);
      await update.current.install();
    } catch (error) {
      await call("finish_update").catch(() => {});
      const message = updateError(error);
      set({ phase: "error", error: message });
      log("install_failed", message);
    } finally {
      running.current = false;
    }
  }, [set, log]);
  return {
    status,
    currentVersion,
    check,
    download,
    install,
    locked: ["backing_up", "installing"].includes(status.phase),
  };
}
export type UpdaterController = ReturnType<typeof useUpdater>;
