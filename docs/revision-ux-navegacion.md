# Revisión de uso de Nexora · Libro y navegación

## Qué cambia en el trabajo de caja

| Necesidad | Recorrido | Qué se conserva |
| --- | --- | --- |
| Registrar un cobro o un gasto | **Entrada** o **Salida** junto a la fecha de registro | La preferencia de fecha y los atajos configurados |
| Introducir varios movimientos seguidos | **Qué conservar al añadir otra** y **Guardar y añadir otra** | La fecha y la clase, más las cajas y el concepto que se marquen para la serie |
| Preparar el informe de lo que se está viendo | **Informes** en la cabecera del libro | La consulta y la opción de informar sobre la selección |
| Analizar un intervalo completo | **Informes → Informes por periodo** | Todas las procedencias, con fechas propias y sin los filtros del libro |
| Entregar documentación | **Informes → Paquete de asesoría** | La elección de documentos permanece bajo control del usuario. Los adjuntos se excluyen al empezar |
| Investigar una cifra | **Resumen** y después una cifra, categoría o jornada | La posición de lectura y el foco al regresar |
| Revisar una coincidencia | **Herramientas → Centro de revisión → Ver pareja** | Ambas ventas quedan visibles para comparar fecha, concepto, caja e importe |
| Contar el efectivo | **Herramientas → Cuadrar efectivo** | El saldo del libro mientras se revisa el recuento y hasta que se confirme un ajuste |
| Probar otra comparación | **Comparar periodos → Cambiar periodos** | Los intervalos y la perspectiva anteriores al cancelar los cambios |
| Comprobar un límite mensual | **Ajustes → Presupuestos** | El límite que se está editando al consultar el gasto original o corregido |
| Volver a trabajar en el libro | **Volver al libro** | La búsqueda, las filas seleccionadas y la posición en la lista |

## Decisiones de diseño

- **La cabecera se centra en el registro.** El acceso superior a Informes y la opción Vista actual del libro abren el mismo diálogo. En el menú lateral, una segunda línea explica cuándo se aplican los filtros.
- **Las vistas de trabajo tienen espacio propio.** Resumen, Jornadas, Documentos, Informes por periodo, Paquete de asesoría, Tareas pendientes y Automatizaciones comparten el área principal. La barra lateral se puede contraer y recuerda la elección del equipo.
- **Las ventanas estrechas tienen navegación directa.** Hasta 1050 píxeles, Navegación abre un diálogo con las pestañas Libro, Informes y Herramientas. Sus dimensiones se mantienen al pasar de una pestaña a otra. Las opciones largas se desplazan dentro del panel.
- **Las tareas frecuentes se encuentran por su nombre habitual.** Ctrl + K o ⌘ + K abre Acciones y atajos. Las flechas recorren los grupos y la búsqueda entiende expresiones como «facturas», «reabrir» o «gastos». Ctrl + F o ⌘ + F busca dentro del historial y de Ajustes cuando uno de esos paneles está abierto.
- **Los estados pendientes son explícitos.** En la comparación, editar fechas oculta el resultado anterior y su exportación hasta volver a comparar o cancelar los cambios. La exportación comprueba el periodo y la revisión del libro. Al salir de la ficha de un documento o de Automatizaciones se pide confirmación si se perderían cambios.
- **La privacidad de pantalla tiene un alcance concreto.** Oculta importes en el libro, en el resumen y en las tablas de vista previa, incluido el reparto en céntimos. Los archivos exportados conservan los importes. La opción de privacidad no sustituye al cifrado.

- **Las opciones se muestran cuando se pueden usar.** En un libro sin categorías, Ajustes propone crear la primera con un ejemplo. Cuando hay categorías, aparecen el buscador y las reglas. La fusión requiere abrir su propio panel dentro de la edición.
- **Los importes tienen una explicación textual.** El arqueo indica si falta o sobra efectivo. Presupuestos identifica el exceso aun cuando la barra llega al máximo. Ambos flujos muestran el importe exacto.
- **Los controles comparten el tema de Angular Material.** El acento se define en la raíz del documento para que lo hereden tanto la vista como los menús, selectores y diálogos. Con movimiento reducido, el texto y su fondo cambian de color al mismo tiempo.

## Criterios para mantener la interfaz

Las rutas y el acceso a la página activa se definen en `src/operations/routes.ts`. El orden de la barra y los menús se comparte en `src/operations/navigation.ts`. Los controles usan Angular Material y los colores, bordes y tamaños comunes se definen en el tema. La navegación compacta y las páginas de trabajo se cargan al necesitarlas.

Para revisar modificaciones futuras, repetir la navegación con teclado y entrada táctil simulada, comprobar el retorno al libro con movimientos seleccionados, cambiar las fechas antes de descargar y cancelar la salida de una ficha editada. Revisar también el contraste en ambos temas, el ajuste a 320 píxeles y el comportamiento con texto ampliado. Los recorridos automatizados se incluyen en `tests/e2e/operations.spec.ts`, `keyboard-workflow.spec.ts`, `appearance.spec.ts`, `control.spec.ts`, `daily-workflows.spec.ts`, `entry-filters.spec.ts` y `production.spec.ts`.
