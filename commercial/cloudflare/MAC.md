# Alojamiento temporal de Nexora en macOS

Cloudflare Access controla la entrada al panel y al origen administrativo. Cloudflare Tunnel conecta los dos dominios de la autoridad con el Mac. PostgreSQL y las dos API escuchan en el bucle local. Docker Desktop proporciona la base persistente y launchd arranca la autoridad y el conector en la sesión del usuario.

La [regla WAF de dispositivos](device-waf.json) limita `api-licencias.uvh.es` a solicitudes POST a `/v1/challenge` y `/v1/prove`, sin parámetros de consulta. Si se usa otra zona, adaptar el hostname y añadir la regla a la fase `http_request_firewall_custom` de esa zona. Conservar las reglas existentes. Verificar que un desafío válido responde y que una ruta, un método o una consulta fuera del contrato se bloquean antes de llegar al túnel.

## Datos y procesos

- La carpeta privada `~/.local/share/nexora-licencias` contiene la configuración de ejecución, el token del túnel, el archivo de auditoría local y las referencias de firma. Conservarla fuera del repositorio. La referencia de firma solo funciona en el Secure Enclave de este Mac.
- PostgreSQL usa el volumen Docker `nexora-licencias-postgres`. Su cuenta de servicio tiene los permisos de `nexora_runtime`. Para poner en marcha la autoridad, Docker Desktop debe estar activo y el usuario debe haber iniciado sesión. El Mac debe mantenerse encendido, despierto y conectado.
- El agente del túnel ejecuta `/usr/bin/caffeinate -s` seguido del comando `cloudflared` como argumentos. macOS aplica esta protección contra la suspensión mientras el túnel se ejecuta y el equipo está enchufado. La pantalla puede apagarse. La protección se libera al detener el túnel. En batería, el servicio puede quedar interrumpido si el Mac se suspende.
- La autoridad usa `LICENSE_SIGNER=mac` y `AUDIT_PROVIDER=local`. Compilar el firmante con `swiftc -O commercial/authority/src/mac-signer.swift -o RUTA_PRIVADA`. Su comando `create` escribe un identificador protegido por hardware e imprime el punto público SEC1 en base64. El comando `sign` recibe un mensaje binario por la entrada estándar y devuelve la firma DER.
- En el Mac, `AUTHORITY_TRUST_CLOUDFLARE=1` activa un límite por dirección de cliente antes de leer el cuerpo de una solicitud de dispositivo. Usar esta opción solo con el túnel de Cloudflare y la autoridad enlazada al bucle local. Cada dirección puede enviar hasta 60 solicitudes en ráfaga y sostiene 120 por minuto.
- El archivo de auditoría local verifica SHA-256 y evita sobrescribir eventos al reintentar. En este alojamiento el archivo y la base comparten equipo. Mantener copias cifradas verificadas en un destino separado para cubrir averías o pérdida del Mac.
- La raíz está cifrada con age. Tras custodiar el archivo cifrado y su identidad en almacenamiento fuera de línea, retirar la identidad del equipo que aloja el servicio. No copiar una clave privada raíz al servidor de destino.

## Actualizar los agentes del Mac

La autoridad y la tarea de copias se ejecutan desde `~/.local/share/nexora-licencias/releases/<commit>/commercial/authority`. Así launchd puede volver a arrancarlas aunque el checkout esté en `main`. Las variables, los datos de PostgreSQL, el túnel y las claves de firma se mantienen fuera del directorio de cada revisión.

Preparar cada revisión con `git archive` de un commit verificado y ejecutar `npm ci --omit=dev --ignore-scripts` dentro de su directorio `commercial/authority`. Comprobar `src/server.mjs` y `src/backup-local.mjs` con `node --check`. Guardar una copia de los archivos `.plist` actuales y cambiar únicamente la ruta al script en `ProgramArguments`. Recargar primero la autoridad con `launchctl` y comprobar que el proceso nuevo escucha en los dos puertos locales. Después recargar el agente de copias y comprobar que produce un archivo cifrado. Si falla el arranque, restaurar los `.plist` anteriores y volver a cargar los agentes. Antes de retirar una revisión, comprobar que ningún agente la referencia.

## Alta de la llave del propietario

Para reabrir el alta inicial de una llave del propietario, confirmar de nuevo su referencia de Cloudflare y que está listo en el panel. Desde una sesión de administración de PostgreSQL, configurar `OWNER_ADMIN_DATABASE_URL` fuera del repositorio y ejecutar `node commercial/authority/src/open-owner-key.mjs REFERENCIA_CF`. El comando abre cinco minutos y registra la apertura. Requiere OTP confirmado y no modifica las cuentas que ya tengan una llave o una ventana activa.

## Copias del Mac

El agente `com.nexora.licencias.backup` ejecuta la copia cifrada diaria a las 03:20. Usa una cuenta propia del grupo `nexora_backup` y un servicio de libpq con contraseña en un archivo privado. El proceso de copia solo recibe la clave pública de age.

El comando `node --env-file=/ruta/backup.env commercial/authority/src/backup-local.mjs` espera `PGSERVICE`, `PGSERVICEFILE`, `PGPASSFILE`, `BACKUP_DIRECTORY` y `BACKUP_RECIPIENTS_FILE`. Usa `pg_dump` y `age` del PATH. Publica el fichero solo si ambos procesos terminan correctamente. Para comprobar el último resultado, revisar `backup.out` y `backup.err` en la carpeta privada.

La copia local queda disponible aunque la autoridad esté detenida, siempre que PostgreSQL siga accesible. Las copias locales no se registran como copias externas confirmadas en el panel. Para recuperar ante pérdida del equipo, mantener fuera del Mac un ejemplar de los volcados cifrados, el archivo de auditoría y las identidades de descifrado bajo custodia separada. Si el historial de auditoría es posterior a la copia, hace falta recuperar una base más reciente antes de volver a emitir licencias.

Configurar `LOCAL_BACKUP_DIRECTORY` en la autoridad para que Supervisión muestre la fecha del último archivo local publicado. La fecha es informativa. La integridad del volcado se comprueba en un ensayo de restauración y la copia externa conserva su propio indicador.

Para una migración, se puede reunir el volcado, el historial de auditoría, el directorio firmado, la JWK del firmante y la configuración de la autoridad en un archivo `.tar.age`. Probar antes el volcado en una base aislada con `check:restore`, y validar el archivo cifrado usando la suma SHA-256 adjunta. El paquete contiene configuración sensible y debe permanecer cifrado fuera del repositorio. Guardar la identidad de descifrado por separado. Tras recuperar, sustituir las rutas y credenciales de la base, configurar un nuevo firmante en el destino y mantener la raíz privada en su custodia independiente.

## Pasar a otro servidor

1. Hacer una copia cifrada de la base y comprobar que el archivo de eventos está completo. Exportar las claves operativas **públicas**, el directorio firmado y el inventario de operadores. Preservar por un canal seguro las claves de invitaciones, OTP y servicio que deban seguir activas.
2. Crear un firmante en el destino. Firmar desde el equipo fuera de línea una revisión que incluya ambos firmantes públicos y conservar la misma raíz. Así los clientes ya instalados pueden verificar la transición.
3. Detener las escrituras locales y sincronizar las últimas revocaciones, los cupos y los eventos. Aplicar la [restauración en cuarentena](../authority/RECOVERY.md). Mantener un solo servidor autorizado para emitir.
4. Verificar el panel, el OTP, WebAuthn, las firmas y una activación sintética. Cambiar el conector del túnel al destino y verificar la API de dispositivos conservando los mismos dominios.

## Compilación de la edición comercial

Usar `src-tauri/tauri.commercial.conf.json` junto con la opción `commercial-licenses`. La edición tiene identificador propio para mantener sus datos separados de la edición estable. El ejecutable comercial deshabilita el actualizador hasta disponer de su propio canal firmado.

Exportar `NEXORA_COMMERCIAL_ORIGIN=https://api-licencias.uvh.es` y `NEXORA_COMMERCIAL_ENV=production`. Tomar `NEXORA_COMMERCIAL_ROOT_KID` y `NEXORA_COMMERCIAL_ROOT_POINT` de los campos públicos `rootId` y `rootPoint` del directorio firmado. En macOS, ejecutar `npm run desktop:build -- --config src-tauri/tauri.macos.conf.json --config src-tauri/tauri.commercial.conf.json --features commercial-licenses --bundles app`. En Windows, omitir la configuración de macOS y usar el paquete NSIS. Verificar las credenciales de firma de cada versión, el acceso al almacén de claves del sistema y la activación en hardware antes de distribuir.

La compilación de macOS descrita arriba solo sirve para comprobar el empaquetado. Para probar activaciones reales, instalar una identidad **Developer ID Application** y obtener un perfil Developer ID vigente para `com.nexora.cashbook.commercial` que autorice su grupo de llavero. Configurar `APPLE_SIGNING_IDENTITY` con el nombre exacto de la identidad y `NEXORA_MAC_PROVISION_PROFILE` con la ruta del perfil fuera del repositorio. Con las cuatro variables públicas de licencias configuradas, ejecutar `node scripts/commercial-macos-signing.mjs`. El comando comprueba el equipo, el identificador, la vigencia y el grupo, incrusta el perfil y verifica la firma y los permisos del paquete resultante. Todavía hay que comprobar una activación en hardware y notarizar la app antes de distribuirla.

## Generar un instalador de prueba para Windows

El flujo `commercial-windows-qa.yml` compila en un runner Windows x64 y conserva durante tres días un artefacto privado con el instalador NSIS y su suma SHA-256. Usa las variables públicas de GitHub `NEXORA_COMMERCIAL_ORIGIN`, `NEXORA_COMMERCIAL_ROOT_KID` y `NEXORA_COMMERCIAL_ROOT_POINT`. En la rama de licencias, una subida inicia la compilación solo si el mensaje del último commit empieza por `qa(windows): compilar `. El flujo admite lanzamiento manual si está disponible en la rama predeterminada. El instalador es de prueba y su descarga está en la ejecución de GitHub Actions. La comprobación de activación, reinicio y persistencia de la clave se hace en Windows con TPM.

En un Windows de pruebas con TPM inicializado, ejecutar `cargo test --locked --manifest-path src-tauri/Cargo.toml --features commercial-licenses --lib windows_tpm_reopens_the_same_key_and_verifies_a_signature -- --ignored`. La prueba usa el adaptador de la app con una clave desechable y comprueba su reapertura, firma y borrado. El ensayo del instalador sigue incluyendo activación con datos de prueba y reapertura después de reiniciar Windows.

### Compilación local sin perfil de Apple

Para probar en este Mac con el servicio comercial, usa el mismo comando de empaquetado con `--features local-macos-commercial`. La aplicación guarda la referencia de CryptoKit en el Llavero de inicio de sesión y conserva la clave de firma en Secure Enclave. Usa una entrada de llavero y un archivo de autorización propios. El panel comercial solicita una invitación y cuenta esta instalación como equipo independiente. Tras recompilar con firma ad hoc, macOS puede pedir permiso para volver a abrir la entrada. Para la distribución se mantiene la compilación aprovisionada.
