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
