# Implementación de la revisión y compatibilidad de Nexora

Alcance: Windows 11 x64 y macOS 12+ Apple Silicon, con el identificador existente y sin certificados comerciales. No se han publicado versiones ni modificado los datos de la aplicación instalada. Los cambios locales anteriores se conservan en la rama `codex/cross-platform-hardening`.

## Cobertura de los 32 puntos de la revisión

| Punto | Resultado implementado |
| --- | --- |
| 1 | Apertura valida los datos antes de cachear el motor; recuperación conserva una imagen de rescate aunque el estado activo sea inválido. |
| 2 | Guardar invalida lecturas y finaliza el indicador de carga; regresión de lectura y escritura solapadas. |
| 3 | Validación compartida de nombres, identificadores y caja activa en inicialización, edición y copias. |
| 4 | El informe recalcula meses después de incorporar días vacíos. |
| 5 | CSV conserva negocio, alcance, generación y advertencia de parcialidad. |
| 6 | Desactivar observaciones las excluye también de Movimientos en XLSX. |
| 7 | La revisión de selección identifica anulados y su ausencia de efecto monetario. |
| 8 | Escape cierra Ajustes y consulta los cambios pendientes. |
| 9 | El asistente recuerda la inicialización confirmada y reintenta solo la lectura. |
| 10 | Historial muestra papel, orientación, observaciones, desglose y tipos de informe. |
| 11 | La vista consulta filas y asignaciones del periodo y obtiene el saldo previo mediante agregación. |
| 12 | Guardado valida la consulta sin construir una vista completa previa; lecturas de edición y orden limitadas al movimiento o jornada. |
| 13 | El dominio comprueba si las filas ya están ordenadas; Angular conserva el orden del motor. |
| 14 | Atribución y búsqueda de cajas usan mapas/conjuntos y acumulación por pasada. |
| 15 | El servicio conserva solo la consulta pendiente más reciente tras la lectura activa. |
| 16 | Ventanas de filas con espaciadores de altura medida; mantienen jornadas, selección, foco, salto y orden. |
| 17 | Selección utiliza un conjunto de identificadores disponibles. |
| 18 | Recuperación y retención de archivos pesados utilizan trabajo bloqueante separado; creación de directorios y sincronización documental asíncronas. |
| 19 | Instantánea independiente del PDF: CSV/XLSX siguen disponibles si la vista previa falla. |
| 20 | PDF y exportaciones se generan en workers cancelables. |
| 21 | Exportar e imprimir utilizan cuerpos binarios IPC y rutas Unicode codificadas en cabeceras. |
| 22 | El asistente utiliza una variante del logo ajustada a 640 px, conservando el original. |
| 23 | La promoción distingue HTTP 404 de fallos de red/manifiesto y preserva las plataformas verificadas. |
| 24 | Releases publicadas inmutables; binarios y firmas se verifican localmente y tras subirlos antes de promover el manifiesto. |
| 25 | PDFium existente se compara con una extracción del archivo fijado y verificado. |
| 26 | Copias internas separadas con retención de 30; las copias manuales no se eliminan. |
| 27 | Exportaciones sincronizan el temporal antes del reemplazo y el directorio donde el sistema lo permite. |
| 28 | Guardián de transacción SQLx con rollback al abandonar o cancelar una operación. |
| 29 | EntryDraft contiene campos editables; posiciones, estado y timestamps siguen bajo autoridad del motor. |
| 30 | IPC expone errores con código, mensaje y confirmación; la UI no identifica conflictos por texto traducido. |
| 31 | Comprobación de versión entre npm, Cargo, Tauri y sus lockfiles antes de empaquetar. |
| 32 | PDF se analiza para comprobar movimientos, páginas, dimensiones, avisos y contenido gráfico. |

También se corrigió una carrera de foco detectada en integración: terminar la animación del formulario no debe devolver el cursor al concepto si el usuario ya eligió el importe.

## Compatibilidad entre plataformas

- Compilador de escritorio fija Windows x64 o macOS arm64; macOS configura deployment target y mínimo 12.
- Impresión conserva GDI/PDFium en Windows y PDFKit/AppKit en macOS.
- Los atajos de entradas/salidas son Alt+E/S en Windows y Cmd+Shift+E/S en macOS, respetando la composición de caracteres.
- Restaurar conserva la carpeta de copias del receptor; la recuperación inicial usa el destino local predeterminado y audita su adaptación.
- Workflows manuales comprueban ambas plataformas; paquetes del actualizador y manifiesto distinguen `windows-x86_64` y `darwin-aarch64`.
- Firma ad hoc en Mac; sin Authenticode, Developer ID ni notarización. La firma del actualizador es independiente.

La matriz de pruebas nativas y sus límites se mantienen en [compatibilidad-plataformas.md](compatibilidad-plataformas.md). La configuración y una compilación no prueban la ejecución en macOS 12 ni Windows.

## Comprobaciones reproducibles

```sh
npm run check:versions
npm run test:scripts
npm test
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --lib --tests
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
npm run test:e2e
npm run benchmark:book
npm run benchmark:ui
npm run benchmark:reports
npm run desktop:build
# En macOS Apple Silicon:
npm run test:webkit
python3 scripts/smoke-macos.py
```

Los benchmarks usan datos temporales ficticios. El de interfaz sustituye IPC y mide navegación y renderizado; el del motor compara lectura completa frente a lectura del periodo y mide guardados. No son mediciones de Windows ni del mínimo macOS 12. Resultados locales en Apple Silicon (macOS 27.2): 62 pruebas frontend, 11 de publicación, 38 de integración Rust más 8 de biblioteca con escritorio (7 sin escritorio), 21 E2E en Chromium incluidos los de accesibilidad, 2 de producción en WebKit, compilación Angular y Clippy sin advertencias.

| Movimientos | Filas montadas | Apertura mediana (IPC simulado) | Salto mediano al final |
| ---: | ---: | ---: | ---: |
| 1.000 | 18 | 196 ms | 95 ms |
| 10.000 | 18 | 262 ms | 91 ms |
| 50.000 | 18 | 585 ms | 102 ms |

La referencia Rust de lectura completa usa el mismo motor actual y cambia solo la estrategia de lectura; no representa un binario histórico. Los informes y benchmarks están disponibles bajo `.tools/qa` en este equipo.

| Histórico | Lectura completa de referencia | Lectura acotada | Guardado y refresco | Primer guardado con copia |
| ---: | ---: | ---: | ---: | ---: |
| 1.000 | 4,1 ms | 1,6 ms | 2,9 ms | 22 ms |
| 10.000 | 47,7 ms | 23,8 ms | 35,8 ms | 134 ms |
| 50.000 | 251,9 ms | 155,5 ms | 276,1 ms | 746 ms |

La consulta de octubre del caso de 1.000 movimientos no contiene filas; las consultas de 10.000 y 50.000 devuelven 124 y 620 respectivamente. Los tiempos de guardado, sin historial de ejecución previo comparable, describen la implementación actual.

| Exportación | 1.000 movimientos | 10.000 movimientos | 50.000 movimientos |
| --- | ---: | ---: | ---: |
| CSV | 0,19 s | 0,56 s | 2,48 s |
| XLSX | 0,31 s | 1,79 s | 5,89 s |
| PDF detallado | 1,59 s | 14,66 s | 90,07 s |

PDF de 50.000 movimientos: 9,50 MB, 225 MB de heap JS observados al terminar. La versión de maquetación monolítica no terminó dentro de cinco minutos; la final procesa fragmentos sucesivos y numera el documento unido. El caso de 530 filas verifica todas las filas, la continuidad de la numeración y la aparición única del aviso parcial en A4/A3. Los tiempos de exportación se obtuvieron en el motor de documentos en Chromium, sin tiempo de diálogo, IPC o escritura en disco. La aplicación ejecuta ese motor en workers.
