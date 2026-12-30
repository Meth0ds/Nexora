const unexpected =
  "Nexora ha encontrado un problema inesperado. Vuelve a intentarlo y, si se repite, copia los detalles para pedir ayuda.";

/** Technical failures, from the most specific to the most general. */
const explanations: [RegExp, string][] = [
  [
    /dynamically imported module|importing a module script/i,
    "Nexora no ha podido cargar una de sus partes. Cierra la aplicación y vuelve a abrirla.",
  ],
  [
    /\b(database|disk) (or disk )?is full|no space left|os error (28|112)\b/i,
    "No queda espacio en el disco. Libera espacio y vuelve a intentarlo.",
  ],
  [
    /read-?only (file system|database)|os error (30|19)\b/i,
    "Esa ubicación es de solo lectura. Elige otra carpeta y vuelve a intentarlo.",
  ],
  [
    /permission denied|access is denied|operation not permitted|os error (1|5|13)\b/i,
    "El sistema no permite usar ese archivo o carpeta. Revisa sus permisos o elige otra ubicación.",
  ],
  [
    /being used by another process|os error (32|33)\b/i,
    "Otro programa está usando el archivo. Ciérralo y vuelve a intentarlo.",
  ],
  [
    /no such file|cannot find the (file|path)|os error (2|3)\b/i,
    "No se encuentra el archivo o la carpeta. Comprueba que sigue en su sitio y que el disco está conectado.",
  ],
  [
    /disk image is malformed|file is not a database|SQLITE_(CORRUPT|NOTADB)/i,
    "El archivo del libro no se puede leer bien. No lo borres y recupera una copia reciente desde Copias de seguridad.",
  ],
  [
    /database( table)? is locked|SQLITE_BUSY/i,
    "El libro está ocupado con otra operación. Espera unos segundos y vuelve a intentarlo.",
  ],
  [
    /\bconstraint failed/i,
    "El cambio no encaja con los datos guardados. Actualiza el libro y revísalo antes de repetirlo.",
  ],
  [
    /\btimed out\b|\btimeout\b/i,
    "La operación ha tardado demasiado. Espera un momento y vuelve a intentarlo.",
  ],
  [
    /failed to fetch|load failed|networkerror|error sending request|dns error|connection (refused|reset|closed)/i,
    "No hay conexión con el servicio. Comprueba Internet y vuelve a intentarlo.",
  ],
  [
    /error returned from database|\((os error|code:) \d+\)|SQLITE_|RuntimeError|WebAssembly|Content Security|stack trace|\b(Type|Reference|Range|Syntax)Error\b|cannot read propert|is not (a function|an object|defined|iterable)|command \S+ not found|invalid args|\bat .+\(.*:\d+/i,
    unexpected,
  ],
];

/** The technical text behind each explanation, for whoever has to look into it. */
const details = new Map<string, string>();

/** Says what happened and what to do. Texts already written for people stay. */
export function plainError(message: string): string {
  for (const [technical, explanation] of explanations) {
    const found = technical.exec(message);
    if (!found) continue;
    // A sentence before the failure says what was being done.
    const context =
      /^((?:[^.:]*[a-záéíóúñ]\. )+)/i.exec(
        message.slice(0, found.index),
      )?.[1] ?? "";
    const spanish = /\b(no se|el|la|los|las|una?)\b/i.test(context);
    const text =
      (spanish && !/os error/.test(context) ? context : "") + explanation;
    details.set(text, message);
    return text;
  }
  return message;
}

export function errorDetail(message: string): string {
  return details.get(message) ?? "";
}
