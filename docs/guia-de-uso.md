# Guía de Nexora

## Empezar

Abre Nexora, escribe el nombre del negocio, confirma las cajas e indica el efectivo existente y su fecha de apertura. Si el saldo inicial es cero, marca su confirmación. Elige una carpeta de copias; una unidad independiente también protege frente a la avería del disco principal.

## Introducir dinero

Pulsa **Entrada**, elige las cajas y escribe el importe. Para varias cajas puedes indicar el importe de cada una o usar **Sin desglose**. Si no conoces el desglose, Nexora suma el total al fondo, pero no inventa una recaudación individual. Puedes completar el desglose después.

Usa **Otra entrada** para aportaciones o devoluciones ajenas a las cajas. **Guardar y añadir otra** mantiene la fecha y las cajas. Escribe las cantidades como `1.250,50`, sin importes negativos.

## Registrar gastos

Pulsa **Salida**, escribe concepto e importe y guarda. Usa **Gasto** para compras y pagos del negocio; usa **Otra salida** para retiradas o entregas de efectivo que no sean gastos. Todas las salidas reducen el mismo fondo general.

## Revisar y corregir

El mes actual se abre con sus movimientos visibles. Pulsa un día para contraerlo o cambia entre **Movimientos** y **Resumen diario**. Pulsa el concepto o el lápiz de la fila para editar. El menú de tres puntos permite insertar antes o después, reordenar, consultar el historial y anular. También puedes arrastrar filas dentro de un mismo día cuando no haya filtros activos.

Las correcciones antiguas recalculan automáticamente los saldos siguientes. No hay bloqueos de jornadas. Anular conserva el registro y ofrece **Deshacer**; también puedes activar **Mostrar anulados** y recuperar desde su menú.

En el menú de más acciones del libro, **Ajustar el fondo** permite registrar diferencias justificadas, separadas de entradas y salidas ordinarias. Explica el motivo en el concepto.

## Consultar

Usa las flechas para ir al mes anterior o siguiente, el selector **Periodo**, la búsqueda o **Filtros**. La búsqueda y los filtros válidos se aplican automáticamente; si un importe o intervalo está incompleto, el libro conserva la consulta anterior. Puedes seleccionar un intervalo, una clase, categorías, importes y cajas de procedencia. **Limpiar filtros** ayuda a recuperar la vista completa.

Los importes del resumen superior corresponden al fondo real en el periodo. La banda de consulta muestra únicamente los importes filtrados. Una consulta por caja representa recaudación atribuida, no dinero que permanezca físicamente en esa caja.

## Imprimir y exportar

Selecciona días o movimientos y pulsa **Informes**. La selección se conserva si cambias de mes y su cantidad permanece visible. **Revisar selección** permite comprobar los registros por fecha y quitar los que no quieras incluir. Revisa si el contenido es **Consulta completa** o **Movimientos seleccionados**.

Elige tipo de informe, papel, orientación y estilo. La vista previa se actualiza automáticamente; imprimir y exportar permanecen desactivados hasta disponer del documento actualizado. La vista previa es el PDF que se guardará o imprimirá. Los informes parciales omiten el saldo acumulado y explican el alcance. Excel incluye una hoja del informe y otra con registros y cantidades exactas en céntimos. CSV usa punto y coma y codificación UTF-8.

En la aplicación de escritorio, **Guardar PDF → Guardar con contraseña** protege el archivo con una contraseña propia. Usa de 15 a 127 caracteres, con letras de la A a la Z, números, espacios o símbolos como !, # y %. Así podrás abrir el PDF en lectores como Vista Previa de macOS. Si el libro está cifrado, Nexora destaca esa opción y pide confirmación para guardar el PDF sin contraseña. Los archivos Excel y CSV muestran un aviso cuando proceden de un libro cifrado. Guarda la contraseña del PDF con cuidado. La clave de emergencia del libro no lo abre.

## Copias y restauración

En **Ajustes → Copias de seguridad** puedes revisar la última copia local y la última copia en la carpeta configurada. Nexora verifica una copia local después de cada cambio del libro. Conserva las 30 copias más recientes y, cuando existen, conserva también la última de cada uno de los últimos siete días. Mientras Nexora está abierto, envía la versión local más reciente a la carpeta configurada tras unos 30 segundos sin cambios. Si sigues trabajando, inicia el envío aproximadamente cada dos minutos.

Si aparece **Último cambio guardado · Copia pendiente**, el movimiento ya está en el libro. Usa **Reintentar copia**, elige una carpeta accesible o crea una copia manual. Cuando exista una copia verificada de ese cambio, Nexora permitirá registrar movimientos otra vez.

Para restaurar, elige una copia y revisa negocio, fecha y movimientos. La confirmación sustituye el contenido actual; antes se guarda una copia de recuperación en la carpeta de datos del programa. Una copia corrupta o incompatible se rechaza.

Si un problema del libro impide abrir Nexora, el programa ofrecerá seleccionar una copia antes del inicio. La copia se comprobará y los archivos anteriores se conservarán en la carpeta de recuperación.

Las copias cifradas se abren con la contraseña o la clave de emergencia que estaba vigente al crearlas. La copia local y el libro comparten equipo. Usa una carpeta en otra unidad para protegerte si falla el disco.

## Historial de seguridad

En **Historial del libro → Seguridad** puedes consultar la hora exacta y el resultado de los intentos fallidos y aplazados. Puedes filtrar por fechas, método y resultado. El historial se guarda en este equipo, se conserva al restaurar una copia del libro y mantiene hasta 10.000 intentos de los últimos 180 días. Las contraseñas y las claves de emergencia quedan fuera del registro.

## Atajos

| Atajo    | Acción                    |
| -------- | ------------------------- |
| Alt + E  | Nueva entrada             |
| Alt + S  | Nueva salida              |
| Ctrl + F | Buscar                    |
| Escape   | Cerrar la ventana abierta |

Antes de usar el libro con datos reales, introduce tus saldos iniciales correctos y comprueba una copia y su restauración con un libro de prueba.

## Columnas del libro

**Debe** muestra las salidas de efectivo y **Haber** las entradas. Esta correspondencia se utiliza en pantalla, PDF, Excel y CSV. Los ajustes se identifican por su clase y el saldo mantiene su cálculo habitual.

## Fecha de registro y teclado

Desplegar una jornada solo muestra sus movimientos. Para registrar en esa fecha, abre sus tres puntos y elige **Usar esta fecha para registrar**, o **Añadir entrada / Añadir salida**. La fecha de la nueva operación aparece junto al libro; **Usar hoy** vuelve a la fecha actual.

**Ctrl/⌘ + F** enfoca la búsqueda. **Alt + E** abre una entrada y **Alt + S** una salida. Con el foco en el asa de orden, las flechas arriba y abajo reordenan dentro del día. **Tab** recorre los controles y **Esc** permite cerrar el formulario, pidiendo confirmación si contiene cambios.
