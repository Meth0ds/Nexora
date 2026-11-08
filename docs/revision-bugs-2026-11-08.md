# Revisión de errores — 8 de noviembre de 2026

Se revisaron consultas y concurrencia, guardados, edición, reordenación, apertura, ajustes y cajas, selección, informes y exportaciones, copias y restauración, y el controlador de actualizaciones. Se usaron libros temporales independientes del libro real.

## Errores corregidos

| Área | Problema | Corrección |
|---|---|---|
| Guardado y concurrencia | Una lectura iniciada durante una escritura podía llegar después del error de lectura posterior al guardado y levantar el bloqueo de recuperación. Se podía volver a escribir con una vista antigua. | Invalidar todas las lecturas en curso cuando el núcleo confirma que la escritura terminó y exige recuperar la vista. Prueba con promesas resueltas fuera de orden. |
| Ajustes | Guardar el nombre del negocio con espacios dejaba una referencia local sin normalizar, diferente de la versión guardada por Rust. La pantalla seguía avisando de cambios pendientes. | Normalizar el nombre antes de guardar y actualizar el campo con el valor confirmado. Prueba de uso con espacios iniciales y finales. |
| Cajas | Guardar una caja existente vaciaba también el nombre que se estaba preparando para una caja nueva. | Limpiar ese borrador solo después de crear la caja nueva. |
| Informes | Las preferencias que llegaban tarde podían sobrescribir opciones elegidas por el usuario desde que se abrió el panel. | Aplicarlas solo mientras el formulario siga sin editar y el panel continúe abierto. Prueba con respuesta retrasada hasta después del cambio de tipo. |
| Restauración | El candidato inspeccionado podía permanecer visible tras cambiar la ruta del archivo. | Bloquear la restauración si la ruta actual ya no coincide con la copia inspeccionada. El núcleo vuelve a comprobar la copia preparada antes de restaurar. |
| Actualizaciones | El valor inicial de versión estaba fijado a 1.2.1 y podía mostrarse incorrectamente si fallaba la consulta nativa o en la demostración. | Tomar la versión inicial del manifiesto del proyecto; la consulta nativa la actualiza cuando responde. |
| Actualizaciones | Se podía iniciar la instalación desde Ajustes con cambios del formulario aún sin guardar. | Desactivar Instalar mientras existan cambios y explicar cómo continuar. |
| Importes | La utilidad de edición producía decimales mal formados para céntimos negativos. | Separar signo y valor absoluto antes de formatear. Prueba de −1 y −12550 céntimos. No se cambia la validación de importes ordinarios positivos. |

## Validación

- Compilación Angular de producción: correcta después de las correcciones.
- 31 pruebas unitarias TypeScript: correctas.
- Suite completa de 13 escenarios Playwright: correcta con las primeras correcciones; después, los 8 escenarios del libro, incluido el nuevo caso de preferencias tardías, también pasan. En total se han comprobado 14 escenarios distintos, con repetición de los flujos afectados.
- 23 pruebas contables Rust: correctas; el auxiliar de interrupción está marcado para ejecutarse desde su prueba principal.
- Clippy sin características de escritorio y con todos los objetivos, tratando advertencias como errores: correcto.
- npm audit: ninguna vulnerabilidad conocida en el momento de la revisión.
- diff sin errores de espacios.

## Límites y entrega

Esta revisión no certifica ausencia de errores. La validación nativa de macOS, una sesión con Narrador y el guardado manual de la prueba de impresión siguen pendientes de la entrega anterior. Las correcciones de esta revisión están en el código; el instalador 1.3.0 preparado anteriormente no se ha sustituido ni se ha reinstalado durante esta pasada.
