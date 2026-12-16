# Validación de la entrega local

Comprobado en Windows x64 con Rust MSVC y Visual Studio Build Tools instalados.

## Resultados

- 17 pruebas de importes, fechas y estados del actualizador en TypeScript: correctas.
- 17 pruebas de integración del motor Rust y SQLite, incluida la apertura cero confirmada, la recuperación de un libro dañado antes de iniciar, la devolución inmediata de una entrada guardada, 10.000 movimientos, retención de copias, copia automática fallida y salida abrupta durante una transacción: correctas. Un caso auxiliar se ejecuta únicamente en el subproceso de la prueba de interrupción.
- Carga del PDFium incluido y renderizado de un PDF: correctos.
- Dos pruebas de interfaz con Chromium y el motor Rust real: correctas.
- Prueba interactiva del diálogo nativo y envío a Microsoft Print to PDF: correcta. Se comprobó visualmente el PDF resultante.
- Compilación de TypeScript, producción web y ejecutable Windows: correctas.
- Análisis Clippy con advertencias tratadas como errores: correcto.
- Auditoría de dependencias npm: sin vulnerabilidades conocidas en el momento de la comprobación.

El flujo de interfaz configura una apertura de 450 €, registra una recaudación agrupada de 175 € y 125 € y una salida de 24 €. Verifica 726 € de saldo, consulta de Caja 1 por 175 €, selección, PDF, CSV, XLSX, anulación, recuperación y persistencia al recargar.

Las pruebas del motor también comprueban las agrupaciones sin desglose, su posterior distribución, las correcciones retroactivas, el orden, las fechas, la auditoría, la restauración, las copias dañadas, los destinos de copia inválidos y la separación de ajustes.

Se generaron y revisaron informes extensos en A4 y A3, con encabezados repetidos, numeración y observaciones de varias páginas. Los documentos de prueba contienen únicamente datos ficticios.

## Límites de esta validación

No hay una impresora física conectada que permita verificar el papel. La prueba de impresión usa el controlador local Microsoft Print to PDF.

Se ha publicado la versión firmada 1.0.0 y se ha configurado el canal público de actualizaciones. La firma se verificó contra la clave de la aplicación y una modificación del instalador fue rechazada. GitHub Actions permanece desactivado por petición del propietario.

La prueba `check_public_update` usa el actualizador real de Tauri con un runtime de prueba aislado y una versión anterior como punto de partida. Se ejecutó contra el canal público: detectó 1.0.1, descargó 228.142.114 bytes, comprobó la firma y rechazó el paquete modificado. No abre el libro del usuario ni ejecuta el instalador. La instalación de 1.0.1 se comprobó por separado mediante su instalador local y el arranque de la aplicación instalada.

La regresión de 1.0.1 comprueba que la primera entrada ya aparece antes de introducir la siguiente, que el arrastre cambia el orden y los saldos intermedios y que ese orden se conserva al recargar. Las pruebas del actualizador cubren progreso, copia previa, error de red, firma inválida y fallo de copia sin iniciar la instalación.

En la prueba nativa local de 1.0.1 se observó la creación de la ventana en 795 ms y el registro de inicio midió 6 ms para abrir la base. Se comprobó visualmente la interfaz de la aplicación compilada. Estas medidas corresponden a este equipo y no sustituyen una comprobación en el ordenador donde se observó la demora original.

El propietario confirmó el 6 de noviembre de 2026: «Sí, ambos problemas resueltos», en respuesta a la comprobación de arranque y aparición inmediata de la primera entrada en el ordenador afectado con Nexora 1.0.1. Ambos defectos quedan confirmados como resueltos por su prueba de uso. La impresión física continúa pendiente de comprobación.

Se interrumpió un proceso de prueba tras escribir la cabecera y los miembros de una recaudación, antes del desglose y del COMMIT, sin ejecutar destructores. Al reabrir, no quedaron movimientos ni miembros parciales; el saldo y el historial previos se conservaron y un nuevo guardado funcionó correctamente. También se comprobó que el fallo de la copia automática impide guardar el movimiento y permite reintentarlo tras recuperar el destino.

No se ha llenado físicamente el disco ni se ha interrumpido la alimentación del ordenador. La interrupción comprobada es la de un proceso separado que usa exclusivamente datos temporales.

## Nexora 1.1.0 · Angular Material 3 (7 de noviembre de 2026)

- 22 pruebas unitarias: importes, servicio del libro, lecturas obsoletas, escrituras duplicadas y estados del actualizador.
- 17 pruebas de integración del núcleo Rust; el ayudante de subproceso conserva su marca ignored y es ejecutado por la prueba de interrupción.
- 5 escenarios Playwright completos: registro inmediato, desglose pendiente y completado, corrección de fecha, anulación y deshacer, arrastre persistente, filtros, errores con conservación del formulario, selección entre periodos y dos días no consecutivos, PDF/CSV/XLSX, copia y restauración, teclado, densidad persistente y ventanas equivalentes a 100/125/150 %.
- Prueba independiente de los archivos de producción con CSP, hashes de scripts y nonce de estilos. Material y las pantallas diferidas funcionan sin infracciones CSP. Angular recibe el nonce generado por Tauri mediante CSP_NONCE.
- Compilación Angular de producción: aproximadamente 806 kB iniciales; PDF y Excel se cargan en fragmentos diferidos.
- Instalador firmado para el actualizador, x64, con WebView2 y PDFium incluidos. Instalación silenciosa sobre 1.0.1: salida 0 y registro de Windows actualizado a 1.1.0.
- Arranque observado de la aplicación instalada: ventana en 521 ms y apertura de SQLite en 7 ms. Son medidas de este equipo, no una garantía de tiempo en todos los equipos.
- Se conservó una copia consistente antes de instalar. Comparación de todas las tablas del libro y el historial antes y después de la revisión nativa: contenido idéntico, integrity_check correcto. El libro local estaba sin inicializar y se revisó su asistente sin introducir datos ficticios en él; los flujos contables completos se ejecutaron en el libro temporal de Rust.
- GitHub Actions continúa desactivado. La impresión física en papel no se ha repetido en esta versión; la generación PDF, alcance y motor de impresión existente se conservan.

La comprobación pública final con el actualizador real detectó 1.1.0, descargó los 227.581.004 bytes del instalador, verificó su firma y rechazó una copia alterada. La publicación contiene instalador, firma y latest.json; el código permanece en el repositorio privado. La prueba de descarga no ejecutó el instalador ni abrió el libro del usuario.

## Nexora 1.2.0 · Experiencia y correspondencia Debe/Haber (7 de noviembre de 2026)

- 27 pruebas unitarias: importes, consultas aplicadas frente a solicitadas, respuestas obsoletas, escrituras simultáneas con navegación, cambio de mes desde días 29/30/31 y correspondencia Debe/Haber en informes y CSV.
- 17 pruebas del núcleo Rust correctas; no se modifican cálculos ni esquema financiero.
- 9 escenarios Playwright completos correctos. Incluyen la regresión de 1.1, búsqueda automática, fallo y reintento de consulta, importes inválidos, respuesta antigua retrasada, cinco filas completas visibles en 1366 × 768, revisión de selección, foco inicial, redimensionamiento con formulario abierto, ajustes restituidos, PDF automático y geometría de iconos con su círculo de hover.
- Se midió una diferencia inferior a 1 px entre el centro del SVG y el centro de la capa de hover en botones de icono de la pantalla y el formulario. Ajustes utiliza un engranaje de contorno conectado.
- Comparación visual 1.1/1.2 realizada con el mismo libro ficticio: vista principal, concepto extenso, error de guardado y estado vacío. Las capturas se conservan localmente en .tools/ux-1.2; no contienen datos del negocio del propietario.
- La cabecera única y los controles permanecen visibles durante el desplazamiento del libro. La prueba de producción con CSP y nonce continúa pasando.
- Debe corresponde a salidas y Haber a entradas en pantalla, PDF, impresión, Excel y CSV. Los saldos y los importes almacenados se conservan.

## Corrección 1.2.1 · Motor PDF en producción

El propietario detectó que WebAssembly estaba bloqueado por la política CSP en la instalación nativa. La política incorpora wasm-unsafe-eval para el módulo local del motor documental y data: en connect-src para su carga incorporada; no habilita JavaScript unsafe-eval. El servidor de pruebas obtiene la política directamente de tauri.conf.json para evitar divergencias. Una prueba nueva genera el PDF real con un adaptador IPC ficticio y esa política, sin infracciones CSP ni acceso al libro del propietario. El total automatizado pasa a 54 comprobaciones: 27 unitarias, 17 Rust y 10 escenarios Playwright. La candidata 1.2.0 permanece sin publicación pública; la entrega corregida se identifica como 1.2.1.

## Rediseño 1.3.0 — 8 de noviembre de 2026

- Compilación Angular de producción y ejecutable Windows x64: correctos.
- 29 pruebas unitarias TypeScript y 23 pruebas contables Rust: correctas; el auxiliar de interrupción se ejecuta desde su prueba principal.
- 13 pruebas Playwright: correctas, incluyendo registro, edición, selección entre periodos, filtros, errores recuperables, exportaciones, CSP/WebAssembly, centrado de iconos y accesibilidad automática.
- Muestra de 1.000 movimientos: cinco filas completas visibles en 1366 × 768, con conceptos largos; panel adaptable y captura con alto contraste.
- Axe sobre libro, formulario de entrada y Ajustes: sin infracciones automáticas WCAG A/AA detectadas en esos estados. Esto no equivale a certificar todos los estados ni a una prueba con Narrador.
- Instalador Windows 1.3.0 y firma del actualizador generados. Firma verificada independientemente con la clave pública incluida en la aplicación.
- Actualización local de 1.2.6 a 1.3.0: código de salida 0 y versión del ejecutable comprobada.
- Copia anterior y posterior: integridad SQLite correcta. Comparación completa de las nueve tablas: idénticas, incluidos seis movimientos y 41 eventos de historial.
- Aplicación instalada abierta y revisada con el libro Osorio: saldo 2.308,94 €, jornadas recientes primero y seis movimientos visibles.

### Comprobaciones todavía pendientes

No se dispone de un entorno macOS en esta ejecución: no se ha compilado ni instalado allí la 1.3.0. Tampoco se ha completado una sesión con Narrador de Windows ni una comparación cronometrada del arranque frente a 1.2.6. Las pruebas de impresión/exportación automatizadas no prueban una nueva impresión física de esta versión.

### Recuperación después de una escritura confirmada

El núcleo distingue un fallo de lectura posterior al guardado mediante el marcador NEXORA_WRITE_COMMITTED. La interfaz conserva el contexto, impide repetir la escritura y ofrece actualizar el libro. La prueba reproduce una escritura real seguida de una respuesta de lectura fallida: se recupera exactamente un movimiento con una sola petición de escritura. Suite final: 13 escenarios Playwright y 23 pruebas contables correctos.

La vista previa de la instalación nativa 1.3.0 se ha abierto con el libro Osorio y se ha comprobado el diálogo de impresión de Windows con Microsoft Print to PDF. El guardado final del archivo está pendiente por un fallo del controlador de automatización al localizar el campo de nombre; no se considera impresión completada.

## Correcciones 1.3.1 — 9 de noviembre de 2026

- 38 pruebas unitarias TypeScript y 14 escenarios Playwright, con exportación de saldos Excel, PDF sencillo sin marca, normalización de cajas, borrador conservado y ruta de restauración cambiada.
- Instalador firmado validado con la clave pública del actualizador; una alteración es rechazada.
- Instalación sobre 1.3.0: salida 0, ProductVersion 1.3.1. Copias SQLite consistentes antes/después, integrity_check correcto y las nueve tablas idénticas (seis movimientos y 45 eventos de historial).
- El usuario limita esta validación a Windows; macOS queda aplazado. La comprobación de arranque con control de Windows fue detenida mediante Escape. Impresión física y Narrador continúan pendientes; no se presentan como pruebas completadas.

## Confirmación manual de 1.3.1 y revisión de impresión

El propietario confirmó el 9 de noviembre: «perdon si abre correctamente». El arranque de 1.3.1 queda confirmado por su prueba de uso.

Las correcciones siguientes se preparan como 1.3.2: fallo GDI de cero líneas, limpieza del diálogo al cancelar y mensaje de error obsoleto al reintentar. Pruebas de memoria GDI reales, PDFium y contabilidad: 31 correctas; 38 unitarias y 14 escenarios de interfaz correctos; Clippy de escritorio sin advertencias. La impresión en papel y Narrador no quedan certificados por estas pruebas.

## Instalación local de 1.3.2

El propietario confirmó que había cerrado Nexora. Se verificó ausencia de procesos, hash y firma del paquete, y se conservó una copia SQLite consistente antes de instalar sobre 1.3.1. Instalador con salida 0 y ejecutable ProductVersion 1.3.2. Integridad correcta antes/después y contenido de las nueve tablas idéntico: seis movimientos y 45 eventos de historial.
## Medición de rendimiento

Ejecuta las mediciones en un equipo sin otras cargas intensivas y anota el sistema, la arquitectura, la versión de Node, el navegador y el commit. Compara siempre el mismo caso con la misma configuración.

```sh
npm run benchmark:book
npm run benchmark:ui
npm run benchmark:reports -- --repeat-each=3
```

El benchmark de SQLite utiliza libros ficticios de 1.000, 10.000 y 50.000 movimientos. Publica cinco muestras para las fases de arranque y copia, y medianas para lectura, escritura e informe seleccionado. En macOS, compila primero el ejemplo y ejecuta cada tamaño en un proceso independiente para medir su máximo RSS.

```sh
cargo build --manifest-path src-tauri/Cargo.toml --no-default-features --release --example benchmark_book
for size in 1000 10000 50000; do
  NEXORA_BENCH_BOOK_SIZE="$size" /usr/bin/time -l src-tauri/target/release/examples/benchmark_book
done
```

Para añadir A3, notas largas y la comparación de fragmentos PDF de 500 y 1.000 filas, activa `NEXORA_PROFILE_REPORTS=1`. En PowerShell, configura antes `$env:NEXORA_PROFILE_REPORTS = "1"`.

```sh
NEXORA_PROFILE_REPORTS=1 npm run benchmark:reports -- --repeat-each=3
```

Cada caso escribe un `metrics.json` en la carpeta de resultados de Playwright. Compara la mediana y el intervalo de las tres ejecuciones por formato, tamaño y opciones. Los tiempos del worker corresponden al envío de la instantánea a un worker dedicado de prueba. La generación se mide aparte. El pico muestreado de heap JavaScript puede omitir picos breves y debe interpretarse por separado del RSS. En el perfil XLSX, el recuento de celdas se obtiene reabriendo el archivo después de medir la generación.

Guarda los resultados de referencia antes de repetir el benchmark con el cambio. El comparador usa un margen inicial del 25 % sobre cada mediana de tiempo y memoria. Devuelve un error si falta algún caso de referencia, si tiene menos de tres mediciones válidas o si supera el margen. Repite la medición en el mismo equipo cuando un resultado quede fuera del margen.

```sh
node scripts/compare-report-benchmarks.mjs .tools/qa/referencia .tools/qa/benchmark-reports
```

### Referencia de la revisión de 1.5.5

Apple M2, macOS 27.2 arm64, Node 22.23.2 y Chromium de Playwright 1.65.0. Tiempo y heap de exportación expresados como medianas de tres ejecuciones. El presupuesto se obtiene multiplicando cada mediana por 1,25 en el mismo equipo.

| Caso | Movimientos | Tiempo de generación | Heap JS muestreado |
| --- | ---: | ---: | ---: |
| XLSX con notas | 1.000 | 0,266 s | 60 MiB |
| XLSX con notas | 10.000 | 1,199 s | 183 MiB |
| XLSX con notas | 50.000 | 5,476 s | 577 MiB |
| PDF A3 con notas, fragmentos de 500 | 10.000 | 18,324 s | 288 MiB |
| PDF A3 con notas, fragmentos de 1.000 | 10.000 | 18,503 s | 383 MiB |
| CSV sin notas | 50.000 | 3,334 s | 94 MiB |
| XLSX sin notas | 50.000 | 8,861 s | 627 MiB |
| PDF A4 sin notas, fragmentos de 500 | 50.000 | 126,680 s | 418 MiB |

En la serie de 50.000 sin notas, los intervalos fueron 2,026–3,393 s para CSV, 5,195–9,666 s para XLSX y 87,515–128,446 s para PDF. Si el tiempo fluctúa así entre ejecuciones, repite el caso antes de atribuir una diferencia al código.

La mediana de entrega al worker del mismo payload XLSX fue 1,2 ms, 14,7 ms y 59,9 ms para 1.000, 10.000 y 50.000 movimientos respectivamente. El XLSX de 50.000 movimientos contiene 1.050.059 celdas. La mediana de serialización fue 3,096 s.

| Movimientos | Apertura del libro en Chromium, mediana | Salto al final, mediana | Heap JS máximo observado | RSS máximo del proceso Rust |
| ---: | ---: | ---: | ---: | ---: |
| 1.000 | 198 ms | 96 ms | 63 MiB | 16 MiB |
| 10.000 | 297 ms | 102 ms | 67 MiB | 63 MiB |
| 50.000 | 519 ms | 97,8 ms | 91 MiB | 201 MiB |

La interfaz conservó un máximo observado de 19 filas montadas. El benchmark impone un límite de 120 filas. En el libro, investiga un aumento superior al 25 % de cualquiera de las medianas o de los máximos de memoria al repetir el mismo caso en el mismo equipo. El RSS del proceso Rust incluye la preparación del libro ficticio.

## Nexora 1.7.0 · Actualizaciones integradas

El ensayo del 16 de diciembre utilizó perfiles sintéticos y versiones internas 1.6.5 y 1.6.6. Estos números identifican los paquetes del laboratorio. El canal público pasa de la 1.6.4 a la 1.7.0.

- En Windows 11 x64 (compilación 26100) se abrió la instalación 1.6.4 y se aplicó el primer instalador mediante NSIS. Desde la nueva interfaz se pulsó **Reiniciar y actualizar** con la segunda descarga firmada precargada. La reapertura tardó unos 114 segundos bajo emulación x64. No extrapolar ese tiempo a un equipo nativo.
- Se conservaron los dos libros, el libro activo, las columnas originales de 19 tablas y el saldo de 480,50 €. Se comprobaron ambas copias, la integridad SQLite, las claves externas, la versión y la huella SHA-256 del ejecutable extraído del paquete. La caché quedó vacía al terminar.
- El paquete compacto de laboratorio de Windows ocupó 17,12 MiB frente a 300,37 MiB del instalador completo anterior. La VM ya disponía de WebView2.
- En macOS Apple Silicon se aplicaron dos paquetes firmados de laboratorio y se abrió cada aplicación en un perfil temporal. Se comprobó por separado la descarga HTTPS del paquete publicado 1.6.4, la verificación de firma, el rechazo de contenido modificado y la instalación en una carpeta temporal.
- La prueba nativa de almacenamiento cubre libros cifrados y sin cifrar de la 1.6.4, la conservación de sus datos y la copia previa a la migración. La prueba de interfaz de Windows utilizó libros sin cifrar.
- En macOS se repitieron ambos saltos con un libro cifrado. El proceso de la aplicación confirmó la versión sin abrir el libro. El ensayo lo desbloqueó después mediante Rust y comprobó el saldo y la copia cifrada. La prueba de restauración independiente de la 1.6.4 comprobó el saldo, los datos históricos y que la base de origen y su copia permanecían intactas.
- Para la candidata 1.7.0 se compararon el ejecutable y los recursos de los dos instaladores de Windows. Son idénticos. El instalador completo ocupa 300,76 MiB y el compacto 17,13 MiB. En macOS se verificaron el arranque limpio, el catálogo con el segundo libro activo, la firma ad hoc y la coincidencia entre el DMG y la aplicación compilada. Se rechazaron el volumen de solo lectura y los paquetes truncados, con otra identidad o con otra versión.
- El manifiesto público de la 1.6.4 se contrastó con los paquetes firmados de ambas plataformas. Se verificó que el servidor respondió a una solicitud de los últimos 1024 bytes de cada paquete con HTTP 206 y el contenido esperado.

Siguen fuera de la cobertura de este ensayo Windows 10, un equipo sin WebView2, el reinicio desde una sesión cifrada en Windows y el cierre voluntario completo en ambos sistemas. La candidata requiere firma del actualizador y un ensayo del canal de distribución antes de publicarse. Las comprobaciones de migración se pueden repetir en el flujo manual de comprobaciones con el perfil generado por `create_v164_installer_profile`.

### Comprobaciones locales de la candidata

Pasaron 169 pruebas de Angular, 159 de Chromium, 102 de WebKit y 16 del proceso de publicación. La ejecución nativa de Rust registró 78 pruebas de biblioteca y 96 de integración superadas, con 9 omitidas. Después se ejecutaron por separado los ensayos adicionales de restauración en otro perfil, aplicación cifrada y volumen de solo lectura. Clippy terminó sin advertencias con la función de verificación del actualizador activada.

Antes de publicar queda pendiente verificar la candidata firmada en Windows, comprobar los escenarios de Windows 10 y ausencia de WebView2, probar «Actualizar al salir» de extremo a extremo y validar el canal de distribución con los paquetes definitivos. Las pruebas de versiones internas no sustituyen ese ensayo.
