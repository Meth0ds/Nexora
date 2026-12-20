# Guía de Nexora

## Empezar

Abre Nexora, escribe el nombre del negocio, confirma las cajas e indica el efectivo existente y su fecha de apertura. Si el saldo inicial es cero, marca su confirmación. Elige una carpeta de copias; una unidad independiente también protege frente a la avería del disco principal.

## Introducir dinero

Pulsa **Entrada**, elige las cajas y escribe el importe. Para varias cajas puedes indicar el importe de cada una o usar **Sin desglose**. Si no conoces el desglose, Nexora suma el total al fondo, pero no inventa una recaudación individual. Puedes completar el desglose después.

Usa **Otra entrada** para aportaciones o devoluciones ajenas a las cajas. **Guardar y añadir otra** mantiene la fecha y las cajas. Escribe las cantidades como `1.250,50`, sin importes negativos.

En los campos de importe, el punto del teclado numérico escribe una coma decimal. Puedes usar el punto de la fila superior para separar miles.

## Registrar gastos

Pulsa **Salida**, escribe concepto e importe y guarda. Usa **Gasto** para compras y pagos del negocio; usa **Otra salida** para retiradas o entregas de efectivo que no sean gastos. Todas las salidas reducen el mismo fondo general.

## Revisar y corregir

El mes actual se abre con sus movimientos visibles. Pulsa un día para contraerlo o cambia entre **Movimientos** y **Resumen diario**. Pulsa el concepto o el lápiz de la fila para editar. El menú de tres puntos permite insertar antes o después, reordenar, consultar el historial y anular. También puedes arrastrar filas dentro de un mismo día cuando no haya filtros activos.

Las correcciones antiguas recalculan automáticamente los saldos siguientes. Si una jornada está cerrada, reábrela con un motivo antes de corregir sus movimientos. Anular conserva el registro y ofrece **Deshacer**. También puedes activar **Mostrar anulados** y recuperar desde su menú.

Desde el **Historial del movimiento**, abre un cambio y elige una versión para recuperar valores. Compara los datos actuales con los de esa versión y marca los que quieres recuperar. La revisión muestra cómo quedará el movimiento y el efecto en el fondo antes de guardarlo.

Para repetir un registro, elige **Duplicar movimiento** en su menú o en el detalle. Revisa la fecha de registro, el importe y las cajas antes de guardar. Usa **Revisar pendientes** para completar los desgloses de las recaudaciones que aparecen en la consulta. Los importes del reparto deben sumar el total original.

Abre **Ver detalle** en el menú de un movimiento para consultar su importe original, el saldo, la categoría y, en una recaudación, el reparto por caja. Si un filtro de cajas cambia el importe que ves en el libro, el detalle muestra también el importe de la consulta. Puedes editar o duplicar el movimiento desde ahí.

Abre **Más acciones del libro → Plantillas de movimientos** para crear, buscar, editar o eliminar plantillas. También puedes elegir **Guardar como plantilla** en el menú de un movimiento activo. Una plantilla puede tener un importe fijo o pedirlo cada vez. Las recaudaciones admiten un total sin desglose o importes por caja. Si alguna caja deja de estar activa, Nexora te pedirá que revises la selección y el reparto.

Pulsa **Usar plantilla** al abrir una entrada o una salida. Se abre un borrador editable y el saldo solo cambia al guardar el movimiento. Las plantillas se guardan en el libro y viajan con sus copias de seguridad.

En el menú de más acciones del libro, **Ajustar el fondo** permite registrar diferencias justificadas, separadas de entradas y salidas ordinarias. Explica el motivo en el concepto.

## Cuadrar efectivo

Abre **Más acciones del libro → Cuadrar efectivo**. Introduce el total contado o las cantidades de billetes y monedas. Nexora compara el efectivo contado con el saldo real del fondo general de hoy. Si hay una diferencia, puedes guardar el arqueo tal cual o confirmar un ajuste con su motivo. **Historial de arqueos** conserva los importes de cada recuento y permite abrir el ajuste asociado.

## Consultar

Usa las flechas para ir al mes anterior o siguiente y **Periodo** para elegir un mes o un periodo rápido. Pulsa **Rango de fechas** para elegir **Desde** y **Hasta** en el calendario o escribirlas en formato **DD/MM/AAAA**. El rango se aplica automáticamente cuando las dos fechas son válidas e incluye ambos días.

La búsqueda y los filtros de clase, categorías, importes y procedencia se combinan con el rango. El libro conserva la consulta anterior mientras completas un intervalo o corriges un importe. **Limpiar filtros** quita los filtros de movimientos y conserva el periodo elegido.

Los importes del resumen superior corresponden al fondo real en el periodo. La banda de consulta muestra únicamente los importes filtrados. Una consulta por caja representa recaudación atribuida, no dinero que permanezca físicamente en esa caja.

**Consultas guardadas** conserva combinaciones de filtros por libro. Puedes fijar una consulta, usar un periodo relativo o mantener las fechas originales. **Comparar periodos** aplica los mismos filtros a dos intervalos y muestra cambios en las entradas, las salidas, el neto, las categorías y la recaudación atribuida. Los saldos reales de cierre aparecen en su propia fila.

## Cerrar una jornada

En **Vista por día → Cerrar jornada**, revisa el saldo esperado e introduce el efectivo contado. El motivo del cierre es opcional, incluso si hay un descuadre o recaudaciones pendientes. Puedes registrar un ajuste como parte del cierre. **Desglose por caja** es opcional. Puedes dejarlo vacío, anotar una parte del efectivo por caja o desglosar todo el recuento.

En **Protección de la jornada**, puedes elegir una clave para autorizar la reapertura o la revisión de ese cierre. Guarda la clave de recuperación que muestra Nexora al activar la protección. Si se pierde la clave habitual, **Restablecer clave de jornada** usa el código de recuperación una sola vez. **Reabrir jornada** siempre pide un motivo.

**Historial de esta jornada** permite consultar cada cierre o reapertura, con sus cifras, ajustes, motivos y el desglose que se guardó. Si una corrección anterior cambia el saldo de un cierre posterior, se señala como pendiente de revisión y se conserva la versión previa.

## Importar y organizar movimientos

Desde **Más acciones del libro → Importar movimientos**, abre un CSV o XLSX, asigna las columnas y revisa las filas antes de guardar el lote. Para CSV, Nexora detecta coma, punto y coma o tabulador y te pide elegir si hay más de una lectura posible. Si el orden de día y mes es ambiguo, vuelve a las columnas y selecciona el formato de fecha. El historial permite revertir un lote cuando sus movimientos siguen en la versión importada y las jornadas admiten cambios. Adjunta comprobantes PDF, PNG y JPEG al crear o editar un movimiento, o desde su detalle. Se incluyen en las copias del libro.

En **Movimientos recurrentes**, programa una plantilla y abre sus pendientes cuando el cobro o pago sea real. Puedes confirmar el movimiento, reprogramar el vencimiento u omitirlo.

## Cambiar de libro

Usa **Libros** en el encabezado para abrir otro libro, crear uno o importar una copia como libro nuevo. Al cambiar, Nexora vuelve a abrirse con el libro seleccionado. Cada libro tiene su propio cifrado, clave de emergencia y carpeta de copias.

## Imprimir y exportar

Selecciona días o movimientos y pulsa **Informes**. La selección se conserva al cambiar de periodo o aplicar filtros. **Revisar selección** permite comprobar los registros por fecha, identificar los que están fuera de la consulta y quitar los que no quieras incluir. Si eliges **Movimientos seleccionados**, el resumen del informe indica cuántos de los registros incluidos quedan fuera de la consulta visible en el libro.

Si seleccionas dos o más movimientos de una jornada, junto al informe aparecen las **Entradas**, las **Salidas** y el **Neto**. Se usan los importes completos y los anulados tienen efecto cero. Los ajustes se incluyen según aumenten o reduzcan el fondo.

Elige el tipo de informe, el papel y la orientación. La vista previa se actualiza automáticamente y muestra el PDF que se guardará o imprimirá. Usa las flechas o escribe un número para cambiar de página. Los controles de zoom permiten ampliar el documento y volver a ajustarlo al ancho disponible. En una ventana estrecha, alterna entre **Opciones** y **Vista previa**. Los informes parciales omiten el saldo acumulado y explican el alcance. Excel incluye una hoja del informe y otra con registros y cantidades exactas en céntimos. CSV usa punto y coma y codificación UTF-8.

Si el periodo comienza antes de abrir el libro y abarca la fecha de apertura, el desglose del libro y los informes del fondo general muestran cuándo se incorporó el efectivo inicial. Ese efectivo figura por separado de las entradas registradas durante el periodo.

En la aplicación de escritorio, **Guardar PDF → Guardar con contraseña** protege el archivo con una contraseña propia. Usa de 15 a 127 caracteres, con letras de la A a la Z, números, espacios o símbolos como !, # y %. Así podrás abrir el PDF en lectores como Vista Previa de macOS. Si el libro está cifrado, Nexora destaca esa opción y pide confirmación para guardar el PDF sin contraseña. Los archivos Excel y CSV muestran un aviso cuando proceden de un libro cifrado. Guarda la contraseña del PDF con cuidado. La clave de emergencia del libro no lo abre.

Al pulsar **Imprimir** en un libro cifrado, Nexora avisa de que la impresora recibirá los datos del informe. Si eliges imprimir a PDF en el sistema, el archivo podrá abrirse sin contraseña. Puedes elegir **Guardar con contraseña** en el mismo aviso para guardar un PDF protegido.

## Copias y restauración

Cuando una actualización necesita cambiar la estructura del libro, Nexora guarda y verifica primero una copia con la estructura anterior en la subcarpeta `recovery` de los datos del libro. Si el libro está cifrado, esa copia también está cifrada. Si la copia falla o el libro actualizado no supera la validación, Nexora detiene la apertura y conserva la estructura anterior.

En **Copias recientes** puedes activar **Solo copias anteriores a actualizaciones**. Al elegir una, Nexora comprueba su contenido y muestra los datos de la copia antes de pedir confirmación.

En **Ajustes → Copias de seguridad** puedes revisar la última copia local y la última copia en la carpeta configurada. Nexora verifica una copia local después de cada cambio del libro. Conserva las 30 copias más recientes y, cuando existen, conserva también la última de cada uno de los últimos siete días. Mientras Nexora está abierto, envía la versión local más reciente a la carpeta configurada tras unos 30 segundos sin cambios. Si sigues trabajando, inicia el envío aproximadamente cada dos minutos.

Si aparece **Último cambio guardado · Copia pendiente**, el movimiento ya está en el libro. Usa **Reintentar copia**, elige una carpeta accesible o crea una copia manual. Cuando exista una copia verificada de ese cambio, Nexora permitirá registrar movimientos otra vez.

Para restaurar, elige un archivo o abre **Ver copias recientes**. Nexora muestra el nombre del archivo, el negocio, la fecha y el número de movimientos de la copia comprobada. Al confirmar, Nexora guarda primero una copia de recuperación en la carpeta de datos del programa y luego sustituye el contenido actual. Una copia corrupta o incompatible se rechaza.

Si un problema del libro impide abrir Nexora, el programa ofrecerá seleccionar una copia antes del inicio. La copia se comprobará y los archivos anteriores se conservarán en la carpeta de recuperación.

Las copias cifradas se abren con la contraseña o la clave de emergencia que estaba vigente al crearlas. La copia local y el libro comparten equipo. Usa una carpeta en otra unidad para protegerte si falla el disco.

## Bloqueo automático

En **Ajustes → Seguridad**, activa **Bloquear por inactividad**, elige de 1 a 120 minutos y pulsa **Guardar bloqueo automático**. El ajuste se guarda en este equipo y requiere un libro cifrado. El tiempo vuelve a contar al usar Nexora y continúa mientras la aplicación está en segundo plano. Guarda los formularios antes de ausentarte, porque el bloqueo cierra las ventanas abiertas.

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

## Actualizar Nexora

Abre **Actualizaciones** desde Ajustes o desde el aviso de la ventana principal. Pulsa **Buscar actualizaciones** y revisa las novedades antes de descargar. Puedes cerrar el panel y seguir trabajando. Si interrumpes la descarga, Nexora intentará continuarla cuando el servidor permita recuperar el mismo paquete.

Cuando esté lista, guarda los cambios pendientes. **Reiniciar y actualizar** cierra Nexora para aplicar el paquete y volver a abrir la aplicación. **Actualizar al salir** deja la instalación pendiente hasta que salgas de Nexora. En macOS, cerrar la ventana puede dejar la aplicación abierta. Usa **Salir de Nexora** para terminar la sesión.

En **Preferencias de este equipo** puedes cambiar los avisos, la descarga en segundo plano, la recuperación de la vista y el periodo y la presentación de novedades. La descarga automática requiere que esté activada la búsqueda al abrir.

Si falla la verificación, vuelve a buscar la actualización. Si falla la copia de recuperación, revisa el espacio disponible y los permisos del libro antes de reintentar. No borres la carpeta de datos para resolver un problema de instalación.

## Comprobar una actualización desde la 1.7.3

Si cierras la aplicación mientras la instalación está programada y la sesión termina de forma inesperada, vuelve a elegir **Actualizar al salir**. Al volver a abrir, desbloquea el libro que usaste al iniciar la actualización. Si la comprobación no se completa, vuelve a ese libro y pulsa **Reintentar comprobación**. Los demás libros se validan al abrirlos.

En **Actualizaciones → Historial de actualizaciones** se conservan hasta 100 intentos locales. La referencia corta identifica el intento. La sección de diagnóstico permite copiar las referencias completas y los tiempos para soporte. No envía información automáticamente.

Si el libro no abre, conserva la carpeta original y sus copias. Consulta **Copias recientes → Solo copias anteriores a actualizaciones**. Revisa la fecha y los movimientos antes de confirmar una restauración. Si has trabajado desde esa copia, conserva los registros posteriores y compruébalos en una recuperación independiente.
