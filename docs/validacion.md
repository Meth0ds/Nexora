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
