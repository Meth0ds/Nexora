# Recuperación de la autoridad de licencias

Este procedimiento cubre la base comercial. Los libros y las copias contables no participan.

## Preparación

- La base inicial debe contener recovery_gate y una fila de disponibilidad. La identidad normal de la API solo necesita SELECT sobre esa tabla. Usar cuentas distintas para migración, copia y recuperación.
- Configurar pg_dump y pg_restore de la misma versión principal que el servidor o superior. Las pruebas utilizan PostgreSQL 18.
- Mantener copias cifradas y recuperación a un instante concreto mediante el proveedor. Conservar el histórico de WAL por separado. El volcado lógico es un complemento y no garantiza el objetivo de cinco minutos.
- La identidad de recuperación necesita lectura del prefijo de auditoría, listado paginado y acceso a sus sumas SHA-256. No necesita modificar el archivo. Usar el entorno y bucket originales.
- Poner en marcha la conciliación sobre una base aislada. El proceso de verificación lee todo el archivo, por lo que su duración depende del número de eventos.

## Copia lógica

Ejecutar desde commercial/authority con PGSERVICE apuntando al servicio libpq de lectura. El comando node src/backup.mjs escribe exclusivamente el formato personalizado de PostgreSQL por la salida estándar. Enviarla directamente al sistema de copias cifradas de la organización. Si se usa npm, ejecutar npm run --silent backup para evitar texto adicional.

No guardar la salida en el repositorio. Validar el estado de todos los procesos de la tubería y la integridad del objeto cifrado antes de marcar la copia como completa. La copia excluye los datos de recovery_gate, desafíos, autorizaciones pendientes y números de operación efímeros del Worker. Conserva la trazabilidad y los permisos ya entregados.

En Oracle, ejecutar `npm run backup:oci` desde la máquina de copias con `psql`, `pg_dump` y `age` instalados. Configurar `PGSERVICE` con el usuario separado del grupo `nexora_backup` y establecer `LICENSE_ENV`, `OCI_OBJECT_NAMESPACE`, `BACKUP_BUCKET` y `BACKUP_RECIPIENTS_FILE`. Si el bucket está en otra región, establecer `OCI_OBJECT_REGION`. Usar un bucket privado con retención separado de la auditoría. El principal de la máquina solo necesita crear objetos nuevos y consultar sus metadatos. El archivo de destinatarios contiene las claves públicas de age. Mantener las claves privadas de descifrado en el entorno de recuperación. El comando envía directamente el volcado a age, sube exclusivamente el resultado cifrado y registra el recibo después de verificar longitud y SHA-256 remotos. El campo `snapshot_at` identifica el objeto bajo `<entorno>/postgres/v1/` con fecha UTC de seis decimales y sufijo `.dump.age`.

## Restauración aislada

1. Detener las escrituras y las emisiones del servidor anterior. Si está disponible, vaciar su cola de auditoría y comprobar que el archivo independiente está actualizado. Mantener el servicio anterior detenido hasta finalizar el cambio.
2. Restaurar en una base **nueva y vacía**. Usar la salida ya descifrada y autenticada del gestor de copias como entrada para pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname NOMBRE_NUEVO. Reaplicar los permisos mínimos de la infraestructura.
3. Verificar que la tabla recovery_gate está vacía. Una restauración física del proveedor puede conservar la fila original. En ese caso, aislarla antes de cualquier conexión de la API y poner la copia en cuarentena mediante el proceso de operación del proveedor. El bloqueo automático descrito aquí cubre las copias lógicas creadas por este proyecto.
4. Configurar RECOVERY_DATABASE_URL y LICENSE_ENV para la copia. Seleccionar el proveedor original de auditoría con AUDIT_PROVIDER y su configuración. Para un origen local, usar AUDIT_DIRECTORY, y para almacenamiento de objetos, usar AUDIT_BUCKET. Ejecutar npm run check:restore. La comparación comprueba cada identificador y suma SHA-256, el último alta, suspensión, reanudación o revocación de cada licencia, los cupos y los permisos vigentes. Si falta un evento, restaurar una copia más reciente o recuperar hasta el punto adecuado con WAL. No rellenar huecos manualmente.
5. Contrastar el resultado con una fuente operativa independiente. Si una operación nunca llegó al archivo y tampoco está en la copia, la comparación por sí sola no puede detectarla. Revisar además los operadores, las llaves registradas y las políticas de infraestructura. Mantener la autoridad detenida ante incertidumbre.
6. Tras la revisión, ejecutar npm run check:restore -- --release-isolated-restore. Se repite la verificación bajo bloqueo, se invalidan las invitaciones sin usar y los registros de aprobación transitorios, se cancelan las reservas de firma pendientes y se habilita el arranque en una transacción. No se puede repetir en la base original habilitada.
7. La liberación deshabilita las cuentas delegadas activas en la copia y registra cada pausa como recovery_hold. El resultado pausedOperators indica cuántas quedaron en revisión. Descarta los registros OTP sin terminar. Conserva los factores confirmados. Los propietarios requieren revisión independiente antes de liberar la copia. El archivo comercial no acredita el estado de los operadores.
8. Arrancar una sola autoridad, comprobar el panel, una licencia de laboratorio y las entregas pendientes de auditoría. En «Operadores», cotejar referencia, rol y factores con el inventario actualizado antes de reactivar individualmente los accesos delegados. No reactivar si una llave pudo haberse retirado después de la copia. Registrar los tiempos de recuperación y la diferencia entre el último evento confirmado y el punto restaurado.

## Prueba reproducible

Con pg_dump y pg_restore en PATH, ejecutar npm run test:restore. La prueba crea un clúster efímero y dos bases de destino, firma un permiso de laboratorio y compara copias anteriores y posteriores a su revocación. También simula una suma incorrecta y un archivo paginado. No requiere acceso a AWS ni a una base externa.

Con `age`, `age-keygen` y las herramientas de PostgreSQL en PATH, ejecutar `node --test test/backup.integration.mjs` desde `commercial/authority`. La prueba de OCI simula Object Storage y comprueba que una suma incorrecta impide registrar el recibo. La prueba del Mac ejecuta el comando de copia local, comprueba que un fallo de cifrado no publica archivos y verifica que la copia restaurada conserva una licencia revocada. Ambas restauran el volcado en cuarentena con claves de laboratorio.
