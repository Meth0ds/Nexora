# Nexora · Licencias comerciales

Este proyecto tiene su propio protocolo, operadores, identificadores y material de firma. La rama conserva el contrato de comandos de escritorio para evitar cambios en la aplicación estable. No se conecta al servicio piloto ni usa sus claves o base de datos.

## Cloudflare · destino de la migración

Seguir la [guía de cambio a uvh.es](cloudflare/README.md) para el panel privado, las identidades y el túnel. Este procedimiento reemplaza las instrucciones de conexión a Sites que siguen disponibles para el entorno anterior. Las dos variantes usan el mismo servicio de licencias. El dominio activo de WebAuthn lo determina PANEL_ORIGIN.

## Componentes

- Variante anterior · [Panel privado de Sites](https://nexora-control-licencias.nativescarf64.chatgpt.site). El código de Vinext está en panel/. Sin configuración muestra el alta inicial. Se exigen identidad de ChatGPT y código TOTP para consultar el panel. Un operador debe tener una fila habilitada y una llave WebAuthn registrada para hacer cambios.
- authority/ contiene las dos API HTTP, las reglas de asignación, la base PostgreSQL, la cola de eventos y el adaptador de AWS KMS. Solo escuchan en la interfaz de bucle local. La API administrativa usa el puerto 8211 y la de dispositivos el 8212.
- La opción de Cargo `commercial-licenses` selecciona el adaptador comercial y es incompatible con `license-pilot`. Empaquetar con `src-tauri/tauri.commercial.conf.json` para usar un identificador de aplicación independiente. El actualizador Tauri sigue activo en la edición estable y queda deshabilitado en la comercial hasta que tenga un canal de actualizaciones firmado propio.
- La aplicación identifica la instalación por una clave P-256 vinculada al perfil del sistema. La versión actual exige un proveedor de plataforma. No hay alternativa automática de software. Un equipo con varias cuentas puede consumir varias plazas y el servidor todavía no certifica el hardware remoto.

## Pruebas locales

Usar Node 22.13 o posterior, las dependencias de escritorio de Nexora y las del panel de Sites. Ejecutar desde la raíz con las dependencias del proyecto principal instaladas. Para el panel usar el instalador del complemento Sites en `commercial/panel`.

Para las pruebas de restauración, añadir al `PATH` `pg_dump`, `pg_restore` y `psql` de PostgreSQL 18. Si libpq está instalado con Homebrew, usar `export PATH="$(brew --prefix libpq@18)/bin:$PATH"`. La prueba de copias cifradas necesita también `age` y `age-keygen`.

```sh
npm ci --prefix commercial/authority
npm test --prefix commercial/authority
npm run test:restore --prefix commercial/authority
node --test commercial/authority/test/backup-oci.integration.mjs commercial/authority/test/server.integration.mjs
node --test commercial/panel.integration.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --features commercial-licenses --lib --test commercial
npm test
npm run build
```

Las pruebas crean bases de PostgreSQL temporales. Las de navegador necesitan Chromium de Playwright. La prueba del panel utiliza el componente real, una identidad de prueba, un autenticador virtual, las dos API sobre HTTP local, un equipo simulado y firmas reales de una clave efímera. No usa datos de clientes. La prueba entre Node y Rust necesita las dependencias de authority instaladas.

## Auditoría del código comercial

Se revisaron las entradas de Cloudflare y Sites, la autorización administrativa, el protocolo de activación en escritorio, la asignación de plazas, la firma y la recuperación de PostgreSQL. Las comprobaciones de permisos y revocación se ejecutaron con cuentas y licencias sintéticas. La comprobación de los dominios públicos se limitó a consultas ordinarias sin credenciales.

| Hallazgo | Corrección y comprobación |
| --- | --- |
| La API comprobaba el OTP antes de que comenzara la transacción que confirma una llave o modifica una licencia u operador. Un cierre o reemplazo de sesión podía coincidir con una operación en curso. | La transacción comprueba y bloquea la fila de la sesión vigente tras bloquear al operador. El cierre y el reemplazo de sesión se serializan con el cambio. La prueba de WebAuthn verifica el rechazo después de retirar la sesión. |
| La API de dispositivos limitaba la frecuencia. Las operaciones que ya estaban en curso carecían de un límite independiente. | El servidor deja procesar hasta 12 operaciones a la vez y rechaza el exceso con `429`. La prueba confirma que un fallo libera la plaza de procesamiento. |
| El límite de 64 000 bytes del panel estaba implementado únicamente en la entrada de Cloudflare. La ruta anterior de Sites podía leer un cuerpo completo antes de validarlo. | Ambas entradas usan el mismo límite por bytes y validan UTF-8 y la estructura JSON antes de firmar o reenviar la petición. Las pruebas verifican el rechazo de cuerpos sobredimensionados y mal formados. |

En la aplicación, la autorización de escritura se comprueba en Rust, y los permisos firmados quedan vinculados a la licencia, la instalación, el entorno y la caducidad. La prueba de integración verifica esos límites y el ciclo con PostgreSQL. La autoridad comprueba la posesión de la clave del equipo. La certificación remota del chip sigue pendiente. El uso offline conserva sus límites de revocación y de detección de retrocesos tras restaurar un perfil local.

Queda por verificar el ciclo completo en una app macOS firmada y en Windows con TPM, y probar una restauración a partir de una copia externa del alojamiento actual. Las comprobaciones de laboratorio usan autenticadores y copias sintéticos. Los cambios de esta revisión se verifican en la rama comercial antes de cualquier despliegue.

## Puesta en marcha de un entorno aislado

1. Crear una base vacía y aplicar una vez, en este orden, authority/src/schema.sql, authority/src/otp.sql, authority/src/operators.sql y authority/src/monitoring.sql. Separar el usuario de migraciones del de ejecución y usar PostgreSQL con transporte verificado. La tabla operators empieza vacía.
2. Configurar la autoridad en un entorno con gestión de secretos. DATABASE_URL identifica la base. LICENSE_ENV vale staging o production. INVITATION_KEY es material aleatorio independiente de al menos 32 bytes en base64url. PANEL_KEY es un secreto de servicio de alta entropía compartido únicamente con el Worker privado. PANEL_ORIGIN es el origen HTTPS exacto del Site sin barra final.
3. Preparar una clave asimétrica de firma P-256 en KMS. Configurar KMS_KEY_ID, LICENSE_KID, LICENSE_PUBLIC_JWK y la región de AWS. Conceder al servicio solo la firma necesaria mediante su identidad de ejecución. La clave pública JWK debe corresponder al firmante. La firma de cada respuesta se valida antes de la entrega. Configurar además LICENSE_ROOT_JWK, LICENSE_ROOT_KID y LICENSE_DIRECTORY según el apartado de rotación. AUDIT_BUCKET debe apuntar a un archivo S3 independiente con versiones, retención y prohibición de borrado por el proceso de la autoridad.
4. Ejecutar npm start desde authority/. Publicar cada puerto tras su propio origen HTTPS. Limitar tamaño, tasa y concurrencia en la entrada y supervisar los errores. El escritorio solo debe alcanzar las rutas de dispositivos. Configurar AUTHORITY_URL y PANEL_KEY en el Worker del Site, nunca en el escritorio.
5. Con el identificador de usuario confirmado en el Site privado, provisionar el operador con rol owner y una ventana breve de alta en otp_enroll_until para vincular el autenticador. Abrir por separado la ventana enroll_until para WebAuthn. Verificar identidad y titularidad por un segundo canal antes del alta. La ventana se consume al registrar una llave. En «Mis llaves», autorizar la llave de reserva con la primera y registrarla en los dos minutos siguientes. No existe registro público de operadores.
6. Para la aplicación, fijar en compilación NEXORA_COMMERCIAL_ORIGIN al origen HTTPS de dispositivos, NEXORA_COMMERCIAL_ENV al entorno, NEXORA_COMMERCIAL_ROOT_KID al identificador de la raíz y NEXORA_COMMERCIAL_ROOT_POINT al punto público de la raíz SEC1 sin comprimir de 65 bytes en base64url sin relleno. No son secretos. Compilar con la opción commercial-licenses. En macOS la persistencia requiere comprobar la identidad de firma, permisos y acceso al Llavero protegido.
7. Validar primero con licencias sintéticas. Comprobar altas, permisos sin red, reinstalación, sustitución y retirada en equipos físicos antes de pasar a producción.

## Acceso de operadores

La autoridad necesita PANEL_OTP_KEY, una clave independiente de 32 bytes aleatorios codificada en base64url. Conservarla en el gestor de secretos del servidor y mantener una copia de recuperación protegida. No enviarla a Sites, al navegador ni a Nexora. La base guarda la semilla TOTP cifrada con AES-256-GCM y vinculada al identificador de operador. No registrar cuerpos HTTP, cookies, QR ni códigos en el proxy o los logs de aplicación.

1. Para una base comercial existente, detener la autoridad y verificar una copia restaurable. Aplicar solo las migraciones pendientes en orden, primero authority/src/otp.sql, después authority/src/operators.sql y por último authority/src/monitoring.sql. Comprobar la columna operators.revision, la columna panel_access_log.operator_change y el disparador operator_revision antes del arranque. Verificar los privilegios de la cuenta de ejecución sobre las nuevas tablas, columnas y secuencia. No aplicar al piloto.
2. Una vez comprobada la identidad por un canal independiente, el responsable de infraestructura habilita otp_enroll_until durante diez minutos para ese operador. El panel genera una imagen QR localmente en la autoridad y la entrega una sola vez. Escanear con la aplicación de autenticación y confirmar antes de cinco minutos. Si se perdió el QR antes de confirmar, esperar cinco minutos y volver a solicitarlo dentro de la ventana autorizada.
3. En los accesos posteriores se pide un código de seis cifras de la aplicación cada vez que se abre una sesión. El paso es de 30 segundos y se admite una diferencia de un paso. Los códigos confirmados no se admiten de nuevo. Cinco fallos consecutivos bloquean la verificación durante 15 minutos. La sesión dura como máximo 30 minutos y vence a los diez minutos sin operaciones. Consultar el estado de sesión no amplía ese plazo.
4. Los cambios requieren además una llave WebAuthn. Cada operador mantiene una sola sesión activa. Cambiar su rol o deshabilitarlo cierra la sesión. El historial panel_access_log registra las altas, accesos, rechazos, bloqueos y cierres sin almacenar los códigos.
5. Ante la pérdida del autenticador, deshabilitar al operador. Tras identificación independiente y autorización documentada, retirar su factor y revisar las llaves registradas. Volver a habilitar el operador con una ventana de alta limitada. No existe una contraseña universal ni un restablecimiento por correo.

## Delegación de operadores

La pertenencia al Site privado se administra por separado. El acceso al Site no concede acceso a licencias. No abrir el Site al público para vincular operadores. Verificar antes que el espacio permite invitar a la persona concreta sin darle permisos de edición ni despliegue. Si solo admite al propietario, mantener la delegación sin usar hasta disponer de acceso privado por persona.

1. Con la identidad de Sites confirmada, la persona consulta «Mi referencia de operador» en la pantalla de acceso. Verificar por un canal independiente que la referencia corresponde a esa persona. El propietario abre «Operadores», elige «Añadir operador» e introduce esa referencia, el rol y el motivo. La cuenta todavía no tiene un factor OTP.
2. El propietario selecciona «Autorizar alta OTP». La persona tiene diez minutos para el alta y cinco para confirmar el QR dentro de esa ventana. Solo la persona autorizada ve el QR. Si la cuenta es de gestión, actualizar la lista después de vincular el OTP y autorizar la primera llave durante cinco minutos. Una ventana vencida se puede volver a abrir tras verificar la identidad.
3. Los roles asignables son soporte, auditor y gestor. Soporte ve las referencias de licencia y equipo y el historial de operaciones sin motivos privados ni identificadores de los autores. El auditor también puede consultar el registro global de acceso. El gestor puede modificar licencias dentro de sus límites con llave. Por diseño, el panel no crea ni modifica propietarios.
4. Cada cambio requiere motivo y confirmación WebAuthn. Un cambio de rol o la deshabilitación invalidan la sesión, los desafíos pendientes, las ventanas de alta y los registros OTP sin terminar. Los factores confirmados se conservan. Ante pérdida de un factor o duda de titularidad, no reactivar la cuenta hasta completar la recuperación independiente.
5. Revisar «Accesos» para comprobar autor, cuenta afectada, motivo y cambio. Este registro se guarda en PostgreSQL y es independiente del archivo de eventos comerciales. La restauración pausa los accesos delegados. Revisar los roles contra el inventario autorizado antes de reactivar a cada operador.

## Llaves de reserva

Cada propietario o gestor puede registrar hasta cinco credenciales. Para disponer de una reserva real, usar un segundo autenticador independiente y probarlo antes de guardar el primero. Dos credenciales sincronizadas con la misma cuenta no prueban independencia. Registrar la referencia que aparece en «Mis llaves» junto al inventario físico. Para retirar una llave perdida, seleccionar su referencia y confirmar con otra llave de la misma cuenta. La última no se puede retirar desde el panel. El cambio invalida los desafíos restantes y queda reflejado en «Accesos».

Si se pierden todas las llaves, suspender al operador desde la administración de infraestructura. Verificar identidad por otra vía, documentar la autorización, registrar la incidencia y notificar al responsable antes de eliminar las asociaciones antiguas e iniciar una nueva alta controlada. La recuperación de OTP es independiente. Un cierre de sesión no elimina las llaves.

## Operación del panel

- **Accesos** muestra el registro de autenticación en páginas de 25 entradas. El propietario y el auditor ven a todos los operadores. Soporte y gestión solo ven su propia actividad. El filtro de incidencias reúne los rechazos y bloqueos.
- **Actividad** permite recorrer el historial completo de una licencia. El filtro de equipo conserva las altas, decisiones de aprobación, permisos, bajas y retiradas directas. Volver a «Toda la licencia» para consultar los cambios generales.
- **Gestión → Cambiar política** permite al propietario modificar la aprobación y la duración sin conexión de una licencia activa. El paso a aprobación automática anula las invitaciones sin consumir. Las solicitudes anteriores siguen pendientes hasta que se decidan o caduquen. Se registra la política previa, la nueva, el motivo y el número de invitaciones vigentes anuladas.
- Para emitir o renovar sin vencimiento, el propietario debe seleccionar la casilla correspondiente. Un gestor solo puede emitir con vencimiento o ampliar una fecha existente dentro de sus límites. Reducir el plazo de uso sin conexión o adelantar el vencimiento no elimina las reservas ya concedidas.

## Plazas y traslados

La ficha separa los equipos en uso de las plazas reservadas por permisos anteriores. Una reducción programada bloquea altas por encima del objetivo desde el momento de la confirmación. La fecha prevista corresponde al primer vencimiento que permita encajar la ocupación restante en el nuevo límite. Puede adelantarse si se retiran equipos sin permisos vigentes. La aplicación indica la última información recibida del servidor y no concede altas por su cuenta.

En «Cambiar plazas», seleccionar los equipos que se retirarán y revisar el efecto antes de confirmar. Los permisos emitidos entre la consulta y la confirmación pueden cambiar la previsión. El evento de reducción registra la fecha calculada al confirmar. En el equipo retirado, Nexora conserva la fecha de fin de la reserva tras cerrar y volver a abrir. Una invitación nueva sigue siendo necesaria para otro equipo.

## Supervisión

El propietario y el auditor pueden consultar los fallos de firma de renovaciones y de consultas de estado. Los filtros de tiempo, plataforma y versión acotan las cifras de diagnóstico. Las alertas generales siempre se calculan sobre el servicio completo. Las versiones proceden del cliente y solo sirven para diagnóstico. Las muestras se eliminan a los 30 días.

El porcentaje de fallos se calcula con firmas de renovación terminadas en los diez minutos anteriores. Se avisa por encima del 5 % a partir de 20 intentos. Se avisa también de esperas superiores a dos minutos, eventos sin archivar durante más de cinco minutos y ausencia de evidencia de copia en 24 horas. Las peticiones que no llegaron al servicio, las denegaciones comerciales y las entregas canceladas después de firmar quedan fuera de la tasa. Las consultas de estado correctas no generan muestras.

La tarea externa de copia debe insertar en backup_receipts la hora UTC del punto respaldado y la suma SHA-256 hexadecimal del objeto cifrado solo después de comprobar la subida y la integridad. Reservar la escritura a la identidad del proceso de copias. La autoridad solo necesita leer los recibos. Sin esa integración el indicador debe permanecer en «Sin confirmar». La evidencia de entrega no sustituye al ensayo de restauración.

## Comprobación antes del despliegue

Verificar que el proyecto privado de Sites coincide con el identificador de panel/.openai/hosting.json y que el acceso está limitado al propietario. Desplegar la autoridad compatible con OTP y las rutas /v1/access, /v1/keys y /v1/operators antes del panel. Comprobar la identidad de Sites, la sesión, el alta de la llave y el cierre en el dominio definitivo con datos de prueba. La compilación local y el ensayo de Chromium con autenticador virtual no acreditan el despliegue remoto.

## Firma y rotación

La aplicación confía en la clave pública raíz incorporada al compilar. Su privada se mantiene fuera de línea. La autoridad solo recibe la parte pública (LICENSE_ROOT_JWK y LICENSE_ROOT_KID) y el directorio ya firmado (LICENSE_DIRECTORY). El directorio es un JWS compacto ES256 de tipo nexora-keys+jwt con el identificador de la raíz como kid. El contenido tiene exclusivamente las propiedades siguientes.

- aud, igual a nexora.cashbook.staging o nexora.cashbook.production
- revision, entero positivo que aumenta cada vez que cambia el directorio
- nbf y exp, segundos UTC de inicio y fin
- keys, mapa de hasta ocho identificadores de firmantes operativos a puntos públicos SEC1 de 65 bytes en base64url sin relleno

Preparar la nueva revisión con ambas claves operativas, actualizar la autoridad, verificar la distribución del directorio y cambiar el firmante activo. Mantener la antigua clave pública durante la vida de permisos legítimos. Una revisión nueva omite las claves retiradas. No volver a firmar con la misma revisión. Las instalaciones rechazan revisiones anteriores a la última almacenada en su perfil. Esta protección local no equivale a un contador de hardware resistente a la restauración de copias.

Renovar el directorio con más de siete días de margen. Si le queda menos vigencia que al permiso solicitado, la autoridad emite el permiso hasta la fecha de caducidad del directorio. La fecha comercial de la licencia permanece intacta. El servidor de licencias nunca necesita la clave privada raíz.

La sección **Supervisión** muestra la revisión y el vencimiento del directorio cargado. Avisa con 14 días de margen. Si un directorio correctamente firmado caduca, la administración y la devolución de plazas siguen disponibles tras reiniciar la autoridad. Las activaciones, renovaciones y consultas de estado de dispositivos requieren un directorio vigente. Tras instalar una revisión, comprobar en el panel la fecha y el número de revisión informados por la autoridad.

Generar y publicar cada revisión en el equipo fuera de línea con `authority/src/sign-directory.mjs`. El comando recibe la ruta de un manifiesto JSON con `environment`, `rootId`, `expiresAt` (segundos UTC) e `issuers` (mapa de identificadores a JWK públicas P-256), la ruta del directorio de revisiones y la clave raíz privada PEM por la entrada estándar. Si la raíz está custodiada con age, enviar la salida de `age --decrypt` directamente al comando y comprobar el estado de toda la tubería. Mantener un único archivo de revisiones por entorno, con copia protegida, para que el comando pueda comprobar el predecesor y calcular la revisión siguiente. Tras guardar el JWS, imprime la ruta, el identificador, la JWK pública y el punto público SEC1 de la raíz para configurar el servicio y la app. Transferir únicamente esos datos públicos y el JWS al servidor.

## Auditoría

La transacción de negocio escribe un evento y una referencia en outbox. El archivador envía cada evento bajo una clave determinista por entorno, sin sobrescribir objetos existentes. Verifica la suma SHA-256 remota antes de marcar la entrega. En caso de fallo mantiene la referencia pendiente. Aislar el archivo y restringir la identidad del proceso a escritura condicional y consulta de metadatos. El control de retención se configura en el proveedor. Antes de reactivar emisiones tras una recuperación hay que conciliar los eventos pendientes y las últimas revocaciones.

## Límites actuales

La verificación del archivo S3 y del firmante en infraestructura real, la supervisión operativa, las copias externas, los ensayos de restauración y la validación del hardware en producción requieren trabajo adicional. La cola outbox conserva los eventos a entregar. La revocación se aplica al consultar el estado o al vencer el permiso sin conexión. No se garantiza revocación instantánea de un equipo desconectado.

No activar restricciones para clientes actuales sin validar la política de transición. El código de la rama no se ha entregado a los usuarios de la edición estable.

La [guía de recuperación](authority/RECOVERY.md) detalla cómo comprobar una copia lógica en una base aislada y ensayar la recuperación con PostgreSQL 18.
