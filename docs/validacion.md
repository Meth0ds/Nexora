# Validación de la entrega local

Comprobado en Windows x64 con Rust MSVC y Visual Studio Build Tools instalados.

## Resultados

- 12 pruebas de importes y fechas en TypeScript: correctas.
- 11 pruebas de integración del motor Rust y SQLite, incluida la recuperación de un libro dañado antes de iniciar: correctas.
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

No se ha publicado una actualización real en GitHub ni se ha realizado una instalación desde ese canal: faltan el repositorio de distribución y las claves. La integración y los flujos están preparados; el programa no anuncia un canal activo que no esté configurado.

No se ha llenado físicamente el disco ni se ha interrumpido la alimentación del ordenador. Se han comprobado fallos controlados y la atomicidad de las operaciones.
