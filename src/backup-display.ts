import type { BackupInfo } from "./types";

export function backupFileName(path: string) {
  const slash = path.lastIndexOf("/");
  const separator = path.startsWith("/")
    ? slash
    : Math.max(slash, path.lastIndexOf("\\"));
  return path.slice(separator + 1) || path;
}

export function backupTimestamp(value: string) {
  return new Date(value).toLocaleString("es-ES");
}

export function backupReviewDetails(copy: BackupInfo) {
  return [
    { label: "Archivo", value: backupFileName(copy.path) },
    { label: "Negocio", value: copy.business },
    { label: "Fecha de la copia", value: backupTimestamp(copy.created_at) },
    { label: "Movimientos", value: String(copy.entries) },
  ];
}
