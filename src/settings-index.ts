import { normalizeSearch } from "./search-text";

// The same catalog drives navigation, search and the current section's heading.
export const settingsIndex = {
  general: [
    "Negocio y apertura",
    "book",
    "Este libro",
    "nombre identidad saldo inicial efectivo fecha historial empresa",
    "Identifica el negocio y el punto de partida de sus saldos.",
  ],
  boxes: [
    "Cajas",
    "dashboard",
    "Este libro",
    "venta activa inactiva añadir nueva editar renombrar desactivar buscar cajas",
    "Organiza los puntos de venta. Las cajas inactivas conservan su historial.",
  ],
  categories: [
    "Categorías y reglas",
    "filter",
    "Este libro",
    "clasificar etiquetas sugerir concepto fusionar archivar reglas automáticas confirmar si supera importe límite duplicados",
    "Clasifica los movimientos y define sugerencias para el registro.",
  ],
  budgets: [
    "Presupuestos",
    "chart",
    "Este libro",
    "gastos mensuales límites exceso original corregida",
    "Compara el gasto de cada categoría con su límite mensual.",
  ],
  alerts: [
    "Avisos",
    "bell",
    "Este libro",
    "alerta saldo mínimo hora recordatorio cierre jornada confirmación importes altos",
    "Elige cuándo quieres que Nexora te avise mientras trabajas.",
  ],
  app: [
    "Apariencia",
    "palette",
    "Este equipo",
    "aplicación visualización tema oscuro claro sistema densidad compacta escala tamaño color acento perfiles letra grande cómodo texto",
    "Personaliza el aspecto de Nexora. Los cambios se aplican al instante.",
  ],
  workspace: [
    "Espacio de trabajo",
    "view",
    "Este equipo",
    "columnas privacidad importes ocultar saldo fecha inicio registro debe haber procedencia ancho movimientos consulta favorita",
    "Configura cómo se abre el libro y qué datos muestra.",
  ],
  shortcuts: [
    "Atajos de teclado",
    "keyboard",
    "Este equipo",
    "teclas comandos acceso rápido entrada salida buscar guardar movimiento",
    "Consulta las combinaciones de teclas y personaliza el registro rápido.",
  ],
  backups: [
    "Copias de seguridad",
    "folder",
    "Protección",
    "carpeta restaurar recuperar backup crear verificar retención conservación rescate manual automática recientes",
    "Comprueba qué cambios están protegidos y recupera una copia cuando la necesites.",
  ],
  security: [
    "Seguridad",
    "lock",
    "Protección",
    "contraseña clave de emergencia cifrado bloqueo automático inactividad intentos acceso",
    "Controla quién puede abrir este libro y cuándo se bloquea.",
  ],
  trash: [
    "Papelera",
    "trash",
    "Protección",
    "recuperar eliminadas consultas plantillas conservación borradas anulados días retención",
    "Recupera consultas y plantillas antes de que venza el plazo de conservación.",
  ],
  updates: [
    "Actualizaciones",
    "down",
    "Nexora",
    "aplicación versión comprobar descargar instalación buscar actualizaciones al abrir",
    "Consulta la versión instalada y configura la comprobación al abrir este libro.",
  ],
  license: [
    "Licencia",
    "shield",
    "Nexora",
    "activación equipo traslado plaza soporte autorización",
    "Gestiona el acceso de este equipo a Nexora.",
  ],
  reset: [
    "Restablecer",
    "restore",
    "Nexora",
    "valores predeterminados recuperar ajustes iniciales preferencias deshacer",
    "Elige qué preferencias quieres devolver a sus valores iniciales.",
  ],
} as const;

export type SettingsSection = keyof typeof settingsIndex;

export function settingsMatches(section: SettingsSection, value: string) {
  const [title, , group, keywords, description] = settingsIndex[section];
  const text = normalizeSearch([title, group, keywords, description].join(" "));
  return normalizeSearch(value)
    .trim()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

type Destination = [match: RegExp, selector: string, label: string];

const destinations: Partial<Record<SettingsSection, Destination[]>> = {
  general: [
    [
      /nombre|negocio|empresa|identidad/,
      "#business-name",
      "Nombre del negocio",
    ],
    [/saldo|efectivo/, "#opening-amount", "Efectivo inicial"],
    [/fecha|inicio|apertura/, "nx-date-field input", "Fecha de apertura"],
  ],
  boxes: [
    [/anadir|nueva/, "#box-new", "Añadir una caja"],
    [/activa|desactivar/, "#box-filter", "Filtrar por estado"],
    [/editar|buscar|renombrar/, "#box-search", "Buscar cajas"],
  ],
  app: [
    [/densidad|compact/, "#settings-density", "Densidad del libro"],
    [/escala|tamano|letra|texto/, "#settings-scale", "Tamaño del texto"],
    [/tema|oscuro|claro|sistema/, "#settings-theme input:checked", "Tema"],
    [/acento|color/, "#settings-accent input:checked", "Color de acento"],
  ],
  backups: [
    [
      /restaura|recuper|reciente|verificar/,
      "#restore-section-title",
      "Restaurar una copia",
    ],
    [/manual|crear/, "#manual-backup-title", "Crear una copia"],
    [/carpeta/, "#backup-folder", "Carpeta de copias"],
    [/retencion|conserv/, "#backup-retention", "Conservación de copias"],
  ],
  categories: [
    [
      /confirma|supera|importe|limite|duplicado/,
      "#category-limit",
      "Confirmación de importes",
    ],
    [/regla|suger/, "#category-rules", "Reglas de registro"],
  ],
  alerts: [
    [
      /hora|cierre|recordatorio/,
      "#closing-alert button",
      "Recordatorio de cierre",
    ],
    [/saldo|minimo/, "#minimum-alert button", "Saldo mínimo"],
    [/confirm|importe/, "#confirm-amount", "Confirmación de importes"],
  ],
  workspace: [
    [
      /privacidad|ocultar/,
      "#privacy-toggle button",
      "Ocultar importes y saldos",
    ],
    [/procedencia/, "#source-toggle button", "Columna de procedencia"],
    [/saldo/, "#balance-toggle button", "Columna de saldo"],
    [/debe|haber/, "#order-toggle button", "Orden de Debe y Haber"],
    [/ancho|columnas/, "#column-width", "Ancho de importes"],
    [/fecha|movimiento|registro/, "#entry-date", "Fecha de nuevos movimientos"],
    [/inicio|consulta|favorita|abre/, "#startup-view", "Al abrir el libro"],
  ],
  shortcuts: [
    [/entrada/, "#incomeKey", "Nueva entrada"],
    [/salida/, "#expenseKey", "Nueva salida"],
  ],
  security: [
    [/bloqueo|inactividad/, "#auto-lock-title", "Bloqueo automático"],
    [/clave|contrasena/, "#credentials-title", "Contraseña y recuperación"],
  ],
  trash: [
    [/conserv|retencion|dias/, "#trash-retention", "Días de conservación"],
    [/anulado/, "#open-voided", "Movimientos anulados"],
  ],
  updates: [
    [/abrir|buscar/, "#startup-updates input", "Comprobación al abrir"],
  ],
};

function matchDestination(section: SettingsSection, query: string) {
  const key = normalizeSearch(query);
  return destinations[section]?.find(([pattern]) => pattern.test(key));
}

export function settingsDestination(section: SettingsSection, query: string) {
  return matchDestination(section, query)?.[1];
}

export function settingsHint(section: SettingsSection, query: string) {
  return matchDestination(section, query)?.[2] ?? settingsIndex[section][4];
}

export function backupViewFor(selector: string | undefined) {
  switch (selector) {
    case "#backup-folder":
    case "#backup-retention":
      return "options";
    case "#restore-section-title":
      return "restore";
    default:
      return "status";
  }
}
