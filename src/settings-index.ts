export const settingsIndex = {
  general: [
    "Negocio y apertura",
    "book",
    "Libro",
    "identidad nombre fecha inicial saldo historial",
  ],
  boxes: ["Cajas", "folder", "Libro", "ventas activar añadir editar"],
  categories: [
    "Categorías y reglas",
    "filter",
    "Libro",
    "automatización etiquetas fusionar límite duplicados",
  ],
  budgets: [
    "Presupuestos",
    "view",
    "Libro",
    "gastos mensuales límites informes perfiles",
  ],
  alerts: [
    "Avisos",
    "history",
    "Libro",
    "saldo mínimo hora recordatorio cierre jornada",
  ],
  app: [
    "Aplicación",
    "settings",
    "Preferencias",
    "visualización apariencia tema oscuro claro sistema densidad compacta tamaño color actualizaciones",
  ],
  workspace: [
    "Espacio de trabajo",
    "view",
    "Preferencias",
    "columnas privacidad importes ocultar saldo fecha inicio atajos teclado",
  ],
  reset: [
    "Restablecer",
    "history",
    "Preferencias",
    "valores predeterminados recuperar ajustes",
  ],
  trash: [
    "Papelera",
    "history",
    "Protección",
    "recuperar eliminadas consultas plantillas conservación",
  ],
  backups: [
    "Copias de seguridad",
    "shield",
    "Protección",
    "carpeta restaurar backup verificar retención",
  ],
  security: [
    "Seguridad",
    "lock",
    "Protección",
    "contraseña cifrado bloqueo automático",
  ],
  license: ["Licencia", "check", "Protección", "activación equipo"],
} as const;
export type SettingsSection = keyof typeof settingsIndex;
export function normalizeSearch(value: string) {
  return value.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}
export function settingsMatches(section: SettingsSection, value: string) {
  const text = normalizeSearch(settingsIndex[section].join(" "));
  return normalizeSearch(value)
    .split(/\s+/)
    .every((word) => text.includes(word));
}
