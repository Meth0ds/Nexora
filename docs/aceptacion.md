# Evidencias de aceptación de Nexora 1.0.1

La referencia es el plan acordado: efectivo en un fondo común, cajas como procedencia, sin cierres ni bloqueo de jornadas. Esta matriz distingue comportamiento implementado, comprobación y límites de la validación.

| Requisito | Implementación | Evidencia disponible |
|---|---|---|
| Windows, uso local y apertura directa del libro | Tauri y SQLite; asistente solo sin configuración | Instalador 1.0.1 instalado, arranque nativo observado y prueba de configuración completa |
| Identidad Nexora, castellano, euro y decimales españoles | Recursos locales, interfaz, `money.ts` | Capturas de la aplicación y documentos; pruebas de importes |
| Apertura, cinco cajas, fecha y copias | `Setup.tsx` y validaciones Rust | Prueba E2E de apertura de 450 € y pruebas de cero explícito y fechas |
| Resumen, días desplegables, detalle y periodos | `App.tsx`, consultas del motor | E2E de libro, filtros y expansión automática tras guardar |
| Entradas individuales y agrupadas | Miembros y atribuciones independientes del importe conjunto | Pruebas de 175 € + 125 €, consulta individual y saldo consolidado |
| Agrupaciones sin desglose y posterior distribución | Pendientes separados; ninguna distribución inventada | Prueba de agrupación de 300 €, subconjunto y desglose posterior sin cambiar saldo |
| Gastos, otras entradas/salidas y ajustes | Clases del dominio con signo determinado por clase | Pruebas de gasto, ajustes separados y sumas del motor |
| Edición retroactiva, fechas, orden y anulación recuperable | Identidad permanente, versiones y transacciones con auditoría | Pruebas de cambio de fecha, inserción, saldo posterior, conflicto de versión y recuperación |
| Arrastre intuitivo dentro del día | Asa, indicador de destino y configuración HTML5 de Windows | E2E de arrastre, saldo intermedio y persistencia del orden; configuración nativa comprobada |
| Refresco inmediato al guardar | Escritura y devolución del libro bajo el mismo bloqueo Rust | Prueba del primer movimiento en la respuesta y E2E antes de introducir el siguiente |
| Totales filtrados separados del saldo real | Totales de consulta y atribución independientes | Pruebas de filtro por caja y clase, agrupaciones pendientes y días vacíos |
| Importes exactos y validación | Céntimos enteros, cadenas en IPC y BigInt de formulario | Pruebas de céntimo, límites, entradas inválidas y 10.000 movimientos |
| Informes y selecciones parciales | Instantánea Rust; mismo conjunto para PDF/XLSX/CSV | E2E de exportación; pruebas de días no consecutivos y saldos reales de registros seleccionados |
| A4/A3, orientación, estilos, fuentes y paginación | Plantilla PDF, fuentes locales, logo y encabezados fijos | PDFs extensos generados en A4/A3 y revisión de páginas renderizadas |
| Impresión nativa sin lector externo | PDFium incluido y diálogo Windows | Prueba nativa completada con Microsoft Print to PDF y revisión del resultado |
| Copias consistentes, retención y restauración | VACUUM INTO, comprobación de integridad, restauración transaccional y copia previa | Pruebas de restauración/reapertura, copia corrupta, destino inválido y retención sin borrar copias manuales |
| Guardado interrumpido sin registros parciales | Transacción SQLite con clave foránea y auditoría | Salida abrupta de un proceso entre miembros y desglose, reapertura sin registros parciales y nuevo guardado válido |
| Recuperación de un libro que no abre | Candidato comprobado y archivos previos conservados | Prueba de recuperación de una base dañada antes del inicio |
| Datos separados del ejecutable, una instancia escritora | Directorio persistente por identificador; plugin de instancia única y mutex del motor | Configuración y código revisados; persistencia y reapertura comprobadas |
| Inicio no bloqueado por base de datos o actualizaciones | Apertura diferida fuera del hilo gráfico; comprobación de actualización posterior | Ventana observada en 795 ms y apertura de base registrada en 6 ms en este equipo |
| Actualizaciones firmadas y repositorio conectado | Canal público y clave pública incluida; código privado | Releases 1.0.1, descarga con Tauri, firma válida y rechazo de alteraciones |
| Actualización con progreso, errores y copia previa | Máquina de estados y bloqueo antes de instalar; eventos locales | Pruebas de progreso, error de red, firma inválida, copia fallida sin instalar y liberación de bloqueo |
| Publicación sin dependencia de Actions | Compilación/firma local y promoción del instalador | Ambos flujos confirmados como desactivados; 1.0.1 publicada por el proceso local |

## Validaciones que requieren otro entorno

- No hay impresora física conectada: se verificó el controlador Microsoft Print to PDF. Falta la comprobación sobre papel en la impresora del negocio.
- El propietario confirmó el 6 de noviembre de 2026 que Nexora 1.0.1 resuelve tanto el arranque lento como el refresco de la primera entrada en el ordenador afectado. Esta confirmación no incluye la impresión física.
- No se ha simulado una pérdida física de alimentación ni se ha llenado el disco del usuario. Las pruebas verifican transacciones, destinos no disponibles y copias inválidas con datos de prueba.

No se guardaron datos ficticios en el libro del usuario para ejecutar estas comprobaciones. El puente de pruebas utiliza una base temporal, y el ejemplo del actualizador no abre ninguna base financiera.
