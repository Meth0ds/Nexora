# Lista de revisión y depuración de Nexora

Fecha: 8 de noviembre de 2026. Revisión del código de la candidata 1.3.0. Se distingue entre errores, carencias de exportación, protecciones añadidas y comprobaciones pendientes. Una revisión de código o compilación no se presenta como una prueba manual en Excel o en Windows.

## Correcciones de esta segunda pasada

| ID | Tipo | Hallazgo y efecto | Corrección / evidencia |
|---|---|---|---|
| E01 | Error funcional | «Informe» guardaba los importes como cadenas con símbolo €, impidiendo sumas y filtros numéricos normales en Excel. | Celdas numéricas con formato monetario, verificadas reabriendo el XLSX en pruebas unitarias y desde la interfaz. |
| E02 | Error de presentación | Los resúmenes diarios mostraban las salidas positivas, a diferencia del libro detallado. | Salidas negativas mediante la misma utilidad del libro. Prueba de filas del informe. |
| E03 | Error de presentación | Los resúmenes mensuales tenían la misma incoherencia de signo. | Misma corrección y prueba específica. |
| E04 | Error de presentación | El total de salidas del PDF aparecía positivo aunque las filas mostraran salidas negativas. | Total firmado coherente. La generación PDF y la paginación se comprueban en Playwright; falta revisión manual del PDF impreso actualizado. |
| E05 | Carencia de exportación | XLSX no incluía el resumen económico y el alcance que sí figuraban en el PDF. | Hoja «Resumen» con negocio, tipo, alcance, número de movimientos, aviso parcial y totales de la instantánea. En informes parciales omite saldos contables. |
| E06 | Carencia de exportación | La hoja de datos tenía importes originales positivos pero carecía de columnas explícitas del efecto sobre el fondo. | Se conservan las columnas originales y se añaden efecto en céntimos y euros y estado. Las salidas tienen efecto negativo; anulados, efecto cero. |
| E07 | Error de compatibilidad | El módulo documental sobrescribía Buffer global incluso cuando existía una implementación nativa. Las pruebas reales de escritura XLSX en Node reproducían rechazos de streams. | Instalar el polyfill solo cuando Buffer no existe. Pruebas XLSX sin rechazos no controlados y exportación en navegador. |
| E08 | Error de validación | El comando nativo rechazaba extensiones válidas escritas en mayúsculas, como .XLSX. | Comparación de extensión sin distinguir mayúsculas. Prueba nativa en Windows de .XLSX, .CSV y .PDF, incluida sustitución de un destino existente. |
| E09 | Error de limpieza | Si fallaba la escritura del temporal de exportación, podía quedar un archivo parcial. | Intentar eliminar el temporal también cuando falla write, manteniendo el error y el destino original. Prueba nativa con escritura parcial seguida de fallo simulado: se conserva el original y no queda temporal. |
| E10 | Protección de precisión | Convertir todo saldo agregado a número podía perder precisión si sus céntimos superaban el límite entero seguro. | Conservar el valor como texto exacto cuando supera ese límite. Prueba de un saldo extremo. No se afirma que Excel pueda sumar esos valores extremos como números sin redondeo. |

## Correcciones de la primera pasada

| ID | Área | Corrección |
|---|---|---|
| A01 | Concurrencia | Una lectura antigua ya no levanta la barrera de recuperación de una escritura confirmada. |
| A02 | Ajustes | El nombre normalizado coincide con lo persistido; desaparecen avisos falsos de cambios pendientes. |
| A03 | Cajas | Guardar una caja existente conserva el borrador de una caja nueva. |
| A04 | Informes | Las preferencias tardías respetan las opciones que el usuario ya ha cambiado. |
| A05 | Restauración | No se restaura un candidato cuya ruta ya no coincide con la seleccionada. |
| A06 | Versión | El valor inicial de versión procede del manifiesto, en lugar de estar fijado a 1.2.1. |
| A07 | Actualizaciones | No se inicia instalación desde Ajustes con cambios sin guardar. |
| A08 | Importes | El formato de edición de céntimos negativos mantiene el signo fuera de la parte decimal. |

## Matriz detallada de comprobaciones

Estados: **Prueba** = comprobación automatizada existente o ejecutada en esta revisión; **Revisión** = inspección del código y/o compilación; **Pendiente** = falta evidencia suficiente en esta ejecución.

| Área | Comprobación | Estado / evidencia |
|---|---|---|
| Excel | El XLSX generado se puede reabrir | Prueba unitaria y exportación desde interfaz |
| Excel | Debe contiene salidas y Haber entradas | Prueba de columnas y XLSX reabierto |
| Excel | Importes del informe son números | Prueba de tipos y valores de celdas |
| Excel | Formato monetario conservado | Prueba de numFmt |
| Excel | Efecto firmado de una salida | Prueba de columnas nuevas en XLSX |
| Excel | Céntimos originales conservados como texto exacto | Prueba de celdas de Movimientos |
| Excel | Conceptos que empiezan por = no se convierten en fórmulas | Prueba de tipo String y ausencia de formula |
| Excel | Observaciones con comillas, separadores y saltos | Prueba de lectura del contenido original |
| Excel | Saldos extremos no se redondean al exportar | Prueba del límite de precisión |
| Excel | Parciales no presentan una cadena ficticia de saldo | Prueba de encabezados y Resumen |
| Excel | Resumen de salidas coincide con el alcance | Prueba unitaria y de interfaz |
| Excel | Filtros y paneles inmovilizados | Revisión de configuración del archivo |
| Excel | Apertura manual en Microsoft Excel y LibreOffice | Pendiente |
| CSV | UTF-8 con BOM y separador punto y coma | Revisión del generador; CSV en pruebas de interfaz |
| CSV | Escape de comillas, separadores y saltos | Prueba directa |
| CSV | Protección de fórmulas en texto | Prueba directa de = y @ con espacios |
| CSV | Correspondencia Debe/Haber y signos | Prueba de documento |
| PDF | Generación real con la CSP de producción | Prueba Playwright de WebAssembly |
| PDF | Paginación A4 y A3, conceptos y notas extensas | Prueba Playwright |
| PDF | Rechazo de imprimir/exportar una vista previa obsoleta | Prueba Playwright |
| PDF | Preferencias tardías no sobrescriben opciones | Prueba Playwright con respuesta controlada |
| PDF | Alcance y número de registros visibles | Pruebas de selección e informes |
| PDF | Impresión física del código actualizado | Pendiente |
| Archivos | Extensiones válidas en mayúsculas | Prueba nativa Windows de escritura y sustitución |
| Archivos | Error si el destino no se puede escribir | Revisión del comando nativo |
| Archivos | Limpieza del temporal tras fallo | Prueba nativa de fallo de escritura parcial; original intacto y temporal eliminado |
| Archivos | Destino bloqueado por otro proceso | Prueba nativa Windows con acceso exclusivo: error sin alterar el original ni dejar temporales |
| Archivos | Sustitución con Microsoft Excel abierto | Pendiente de prueba en la aplicación |
| Libro | El primer movimiento aparece al guardar | Pruebas Rust e interfaz |
| Libro | Respuestas fuera de orden | Pruebas del servicio y Playwright |
| Libro | Datos y filtros anteriores ante consulta fallida | Pruebas del servicio y Playwright |
| Libro | Guardado confirmado con lectura fallida no se repite | Prueba con escritura real y respuesta simulada |
| Libro | Una respuesta antigua no levanta el bloqueo anterior | Prueba de promesas fuera de orden |
| Libro | Doble envío durante escritura pendiente | Prueba del servicio |
| Libro | Selección entre periodos | Prueba del servicio y Playwright |
| Libro | Consulta por caja sin saldo ficticio | Pruebas Rust e interfaz |
| Libro | Agrupaciones sin desglose y atribución pendiente | Pruebas Rust e interfaz |
| Libro | Completar desglose sin sumar dos veces | Pruebas Rust e interfaz |
| Libro | Correcciones retroactivas, fechas y orden | Pruebas Rust e interfaz |
| Libro | Anulación, recuperación e historial | Pruebas Rust e interfaz |
| Libro | Fecha de apertura y cero confirmado | Pruebas Rust e interfaz |
| Libro | 10.000 movimientos sin perder exactitud | Prueba Rust |
| Interfaz | 1.000 filas, conceptos largos y ventana pequeña | Prueba Playwright |
| Interfaz | Foco, teclado y escalado | Pruebas Playwright; Narrador pendiente |
| Interfaz | Iconos centrados en su área de interacción | Prueba Playwright |
| Interfaz | Contraste y reglas automáticas de accesibilidad | Axe en estados cubiertos; no es una certificación total |
| Ajustes | Guardar nombres con espacios | Prueba Playwright |
| Ajustes | Cambios reales frente a volver al valor original | Prueba Playwright |
| Copias | Restauración y reapertura completas | Pruebas Rust |
| Copias | Copia corrupta rechazada | Prueba Rust |
| Copias | Destino de copia ausente/inválido | Prueba Rust |
| Copias | Retención conserva copias manuales | Prueba Rust |
| Copias | Interrupción de proceso sin transacciones parciales | Prueba Rust con subproceso |
| Actualizador | Descarga, progreso y copia antes de instalar | Pruebas del servicio |
| Actualizador | Firma inválida y red caída | Pruebas del servicio |
| Actualizador | Fallo de copia impide instalar | Prueba del servicio |
| Código | Tipos y compilación Angular de producción | Correctos |
| Código | Compilación Rust con escritorio | Correcta |
| Código | Vulnerabilidades conocidas npm | Ninguna en la auditoría anterior del mismo lockfile |
| Plataformas | macOS y su instalador | Aplazado explícitamente por el propietario; alcance actual Windows |

## Resultado de esta ejecución

- 38 pruebas unitarias TypeScript correctas, incluidas escritura y reapertura de XLSX, precisión, signos y escape CSV.
- Suite completa: 14 escenarios Playwright correctos en la última ejecución, incluida exportación XLSX desde el navegador y reapertura en Node.
- Compilación Angular de producción y compilación Rust de escritorio correctas.
- Una ejecución anterior falló en el escenario de recuperación porque la petición de escritura devolvió HTTP 400 antes de la simulación del fallo de lectura. La repetición completa pasó. Se añadió el cuerpo de la respuesta al diagnóstico de esa prueba. La causa de esa incidencia intermitente no está confirmada y no se considera un fallo resuelto; debe revisarse si vuelve a aparecer.

## Alcance de la entrega

Estas correcciones están incluidas en el instalador Windows 1.3.1 preparado el 9 de noviembre. Se ha verificado su firma con la clave pública del actualizador y el rechazo de un contenido alterado. La candidata se ha instalado sobre 1.3.0 y se han comparado todas las tablas antes/después; la distribución continúa como borrador, sin publicar una actualización. La lista recoge los problemas y controles examinados; no asegura que no puedan existir otros errores.

## Continuación — 9 de noviembre de 2026

El guardado documental se ha aislado en un módulo Rust utilizado por el comando Tauri. Cuatro pruebas nativas Windows comprueban extensiones, sustitución, escritura parcial fallida, destino bloqueado y rutas inválidas. Las cuatro pasan, igual que las 23 pruebas contables. El escenario de recuperación de guardado se ha ejecutado 20 veces con conceptos únicos y sin fallos; no se declara resuelta la causa del HTTP 400 anterior solo por esa repetición.

## Candidata Windows 1.3.1

- Instalador: `Entrega/Nexora_1.3.1_x64-setup.exe`, 227612957 bytes.
- SHA-256: `dd9952c402321fec30a79fa871923037fef2dec52b0d6bc10202ee196ebfa962`.
- Firma del actualizador válida; contenido alterado rechazado.
- 14 escenarios de interfaz correctos en la ejecución previa a esta compilación. El escenario de recuperación utiliza ahora su propia base y puerto efímero para evitar compartir estado con otros casos.
- Clippy sin advertencias.
- Archivo ficticio de validación copiado a `C:/Users/Roberto/Downloads/Nexora-validacion-exportacion.xlsx`; escritura y reapertura automatizada confirman las tres hojas. La apertura manual en Microsoft Excel continúa pendiente.
- La tarea programada utilizada para intentar entregar el archivo falló por falta de sesión interactiva disponible; se eliminó y se realizó la copia directa.

## Última pasada: texto, precisión y PDF sencillo

- E11: reproducido que un nombre de caja como «125,00 €» se convertía al número 125 en Informe. La conversión y formato se aplican ahora solo a columnas monetarias declaradas; nombre y procedencia conservan su texto. Prueba XLSX escrita y reabierta.
- E12: la protección anterior utilizaba el límite entero seguro de JavaScript, superior a las 15 cifras significativas de Excel. Los importes de más de 15 cifras en céntimos se conservan como texto exacto. Prueba de valores positivos/negativos y del resumen reabierto. Referencia: [precisión de Excel](https://support.microsoft.com/en-us/excel/change-formula-recalculation-iteration-or-precision-in-excel).
- PDF simplificado a petición del usuario: sin nombre ni logotipo de la aplicación, sin fondos corporativos; tabla y totales monocromáticos. Negocio, alcance, signos, avisos parciales y paginación conservados. Se ha retirado la opción visual de estilo corporativo, manteniendo compatible la preferencia almacenada.
- 37 pruebas unitarias y 14 escenarios de interfaz pasan con esta plantilla. Los documentos extensos generados tienen 7 páginas A4 y 6 A3 y conservan los 100 movimientos. Extracción de texto y metadatos sin marca; revisión PNG de primera y última página A4 y ejemplo de una página.
- `Entrega/Ejemplo-informe-sencillo.pdf` contiene datos ficticios, apertura de 450 €, entrada de 300 €, salida de 24 € y saldo final de 726 €.

La candidata 1.3.1 fue recompilada tras simplificar el PDF (commit de aplicación `e1ba803`). El tamaño y SHA-256 de la sección Candidata corresponden al archivo final; firma válida y manipulación rechazada.

## E13 — Saldo visible en Excel (comentario del propietario)

El propietario confirmó que el archivo se abría en Excel, pero lo consideró inútil por no mostrar saldo. El archivo de validación anterior correspondía a una selección parcial, que omitía esa columna.

- Libro completo: saldos inicial/final visibles encima de la tabla y saldo por movimiento.
- Selección parcial detallada: columna «Saldo real (referencia)» con el saldo histórico del libro tras cada movimiento, sin recalcular una cadena ficticia con los registros seleccionados. El aviso explica esta distinción y Resumen sigue sin atribuir saldo disponible a la selección.
- Movimientos: nueva columna «Saldo real euros», además de la columna de céntimos exactos conservada.
- Caso comprobado mediante XLSX escrito y reabierto: apertura 450 €, entrada 300 € → saldo 750 €, salida 24 € → saldo 726 €. Seleccionar únicamente la salida conserva como referencia 726 €, no inventa 426 €.
- 38 pruebas unitarias y 14 escenarios de interfaz correctos. La exportación desde la interfaz comprueba ahora los saldos reales en las hojas Informe y Movimientos.
- Nuevo archivo ficticio: `C:/Users/Roberto/Downloads/Nexora-ejemplo-con-saldos.xlsx` (9411 bytes, SHA-256 `cba2d360f37f65fc89f6c0f0ea2addc82023db09da175ecce28c12ddf8501237`). Contiene un libro completo; no se ha sobrescrito el archivo anterior que el usuario podía tener abierto.

La revisión visual del XLSX se realizó importando el archivo exportado y renderizando Informe: saldo, Debe y Haber caben en una tabla de aproximadamente 1176 px de ancho; los saldos inicial y final están visibles arriba. Se redujeron anchuras excesivas, se combinaron las filas de alcance/aviso y se reservaron dos líneas para las cabeceras. La apertura del archivo nuevo en Excel no se atribuye al usuario hasta recibir su comprobación.

El instalador final se recompiló después de E13 y del ajuste de anchuras (aplicación `e1ba803`). Firma válida y contenido alterado rechazado; sustituye la candidata previa 1.3.1, que aún era borrador.

## A09 — Nombre de caja normalizado y cambios pendientes

Se reprodujo con el núcleo real: guardar «  Caja 1  » persistía «Caja 1», pero la pantalla y su referencia local conservaban espacios. La comparación de cambios podía seguir dando un falso pendiente. La prueba de interfaz falló esperando «Caja 1» y recibió «  Caja 1  »; el diagnóstico previo se conserva en `.tools/qa/box-normalization-before/error-context.md`.

La pantalla normaliza el nombre antes de enviar y utiliza la misma versión para el campo y la referencia guardada. El caso corregido verifica el nombre sin espacios, conserva el borrador «Caja pendiente de crear» al guardar la existente y vuelve a «Todo guardado» al vaciar ese borrador. Los 14 escenarios pasan.

La regresión de restauración comprueba ahora que cambiar la ruta después de inspeccionar una copia desactiva Restaurar; volver exactamente a la ruta inspeccionada la habilita. La copia se restaura después por el núcleo real. No se usa el libro del propietario.

## Validación Windows final — alcance confirmado por el propietario

- El propietario pidió validar solo Windows por ahora; macOS queda aplazado explícitamente.
- Aplicación compilada desde `2adf9e0`, incluido A09. Instalador de 227612957 bytes; SHA-256 `dd9952c402321fec30a79fa871923037fef2dec52b0d6bc10202ee196ebfa962`. Firma válida y contenido alterado rechazado.
- Instalación silenciosa sobre 1.3.0: salida 0 y ejecutable instalado con ProductVersion 1.3.1.
- Copia SQLite consistente previa y posterior mediante API de backup; integrity_check correcto. Comparación del contenido completo de las nueve tablas: idéntico, incluidos seis movimientos y 45 eventos de historial. Evidencia local en `.tools/qa/install-1.3.1-before.json` y `install-1.3.1-after.json`. La copia de recuperación está separada de los ejecutables.
- La comprobación mediante control de Windows se interrumpió con Escape. Posteriormente el propietario confirmó manualmente que 1.3.1 abre correctamente. Narrador e impresión física siguen sin validación final.
- El último escenario de interfaz ejecutado incluye A09, conservación del borrador y bloqueo de restauración por ruta modificada: 14 escenarios correctos. Las 38 pruebas unitarias y los casos nativos/documentales anteriores mantienen la cobertura descrita.

## Confirmación de arranque y correcciones de impresión 1.3.2

El propietario confirmó el 9 de noviembre que la 1.3.1 instalada sí abre correctamente. Esta comprobación manual sustituye el pendiente de arranque de esa candidata; no implica comprobar impresión física ni Narrador.

| ID | Hallazgo | Corrección y evidencia |
|---|---|---|
| E14 | Una copia GDI de cero líneas se aceptaba como impresión correcta porque solo se rechazaba -1. | Se rechazan cero y GDI_ERROR. La prueba nativa con contexto inválido falló con la lógica anterior y pasa con la corrección. Otra prueba copia píxeles en una superficie real de Windows y comprueba su contenido. [Contrato oficial de StretchDIBits](https://learn.microsoft.com/en-us/windows/win32/api/wingdi/nf-wingdi-stretchdibits). |
| E15 | El retorno temprano al cancelar PrintDlg no pasaba por la limpieza de recursos. | Un propietario RAII libera el contexto gráfico y los bloques de configuración del diálogo en todas las salidas. La prueba asigna recursos reales, los libera y comprueba que ya no existen; no abre ventanas. Los trabajos se abortan una sola vez y solo si habían empezado. |
| E16 | El mensaje de una impresión fallida permanecía después de un reintento válido. | Limpiar el error al iniciar el nuevo intento. La prueba de interfaz reprodujo el mensaje persistente; pasa después de la corrección con primer intento bloqueado y segundo permitido. |

El nombre predeterminado de impresión PDF es ahora Informe.pdf y el título del trabajo Libro de caja, sin marca de la aplicación. La plantilla PDF sencilla se conserva.

Validación del código modificado: 38 pruebas unitarias, 14 escenarios de interfaz y 31 pruebas Rust nativas/contables correctos; Clippy de escritorio con todos los objetivos y advertencias como errores también pasa. El escenario interactivo de impresión sigue excluido a propósito y el ayudante de interrupción se ejecuta desde su prueba principal. Tras estas comprobaciones solo se incrementó la versión a 1.3.2; las 38 unitarias volvieron a pasar con ese manifiesto. macOS permanece aplazado por petición del propietario.

## Paquete Windows 1.3.2

- Fuente de aplicación: `a5c1f60`.
- Instalador: `Entrega/Nexora_1.3.2_x64-setup.exe`, 227617594 bytes.
- SHA-256: `959ac2add0338c62d0d412ac45f6ba089170b9aa30e4db1967f059664ccf5591`.
- Firma del actualizador válida y contenido alterado rechazado. Instalador, firma y manifiesto subidos al borrador v1.3.2 de distribución. No es todavía una actualización pública.
- La instalación detectó que Nexora 1.3.1 seguía abierta y se detuvo antes de crear copia o ejecutar el instalador. No se cerró ni se interrumpió el programa. Pendiente de que el propietario cierre su sesión de trabajo.

## Instalación final de 1.3.2

Tras confirmar el propietario que Nexora estaba cerrada, se verificó ausencia de procesos y el hash del instalador. Se creó una copia SQLite consistente y se instaló 1.3.2 sobre 1.3.1: salida 0 y ProductVersion 1.3.2.

La copia posterior también supera integrity_check. Comparación del contenido de las nueve tablas: idéntico, incluidos 6 movimientos y 45 eventos de historial. Evidencia en `.tools/qa/install-1.3.2-before.json` y `install-1.3.2-after.json`. Se conserva la copia previa para recuperación.

Esta comprobación demuestra instalación y conservación de datos. No se abrió ni controló el escritorio para atribuirle una nueva prueba manual de impresión o Narrador.
