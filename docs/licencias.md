# Licencias de Nexora

La compilación del piloto se abre como **Nexora Piloto** y utiliza el identificador `com.nexora.cashbook.license-pilot` y un directorio de datos propio. La edición estable sigue usando su actualizador habitual.

## Servicio de activación en Sites

El origen del piloto es [Nexora · Licencias](https://nexora-licencias-piloto.esteemeditem8.chatgpt.site). El código del Worker y del panel está en su [repositorio privado](https://github.com/Meth0ds/nexora-panel-licencias). Sites conserva el registro de licencias en D1. Una escritura condicional por revisión reserva cada plaza y consume el desafío en la misma operación.

Emitir un desafío solo consulta el registro. El servicio autentica el desafío, lo vincula al equipo, a la operación y al código utilizado, y lo acepta durante dos minutos. Una prueba válida se consume una sola vez, incluso si llegan dos peticiones simultáneas.

1. Ejecuta `npm ci`, `npm test` y `npm run build` en el checkout del repositorio del panel. Las pruebas ejecutan el Worker con un D1 temporal y claves efímeras.
2. Genera las claves del servicio con `node keys.mjs /ruta/privada/nueva nexora-pilot-1`. Conserva `worker-secrets.json` cifrado y con acceso restringido. Usa `public-keys.txt` para configurar el servicio y compilar Nexora.
3. Genera las credenciales de administración con `node admin-credentials.mjs /ruta/privada/temporal [usuario]`. Guarda el usuario y la contraseña de `panel.txt` en tu gestor de contraseñas y añade la clave de `autenticador.txt` a una aplicación TOTP en otro dispositivo. El generador usa una contraseña aleatoria de 192 bits y produce los archivos con permisos privados. Cuando hayas comprobado el acceso con esos dos factores, retira los archivos temporales, incluido `runtime.json`.
4. Configura `LEASE_KEY_ID`, `LEASE_PKCS8`, `CODE_HMAC_KEY` y `ADMIN_LOGIN` como secretos de Sites. `ADMIN_LOGIN` recibe el contenido de `runtime.json`. Configura `LEASE_PUBLIC_KEYS` con los pares `id:clave` del archivo público. Si rotas las credenciales administrativas, repite el paso 3 y publica el nuevo valor para invalidar las sesiones anteriores.
5. Publica el Worker con el flujo de Sites. El manifiesto `.openai/hosting.json` conecta `DB` y Sites aplica las migraciones de `drizzle/`. La app usa `/v2/challenge` y `/v2/prove` para activar, renovar y trasladar. En `/v4/status`, el equipo firma cada consulta y el servidor firma la respuesta y la vincula al permiso consultado. El panel usa usuario, contraseña y TOTP. Cada código del autenticador se admite una sola vez. Las sesiones duran 45 minutos y guardar cambios requiere haber verificado la contraseña y el TOTP en los últimos cinco minutos. Al volver a verificar la identidad se sustituye la sesión.

El servicio guarda el identificador aleatorio de licencia, una referencia opaca de venta, plazas, vigencia, huellas de códigos, claves públicas y operaciones administrativas. Los códigos duran 30 días. El libro y sus credenciales permanecen en el equipo. Revisa las cuotas de Sites antes de ampliar el piloto.

## Compilación y distribución

Configura `NEXORA_LICENSE_URL` con el origen HTTPS de activación y `NEXORA_LICENSE_PUBLIC_KEYS` con el contenido de `public-keys.txt`, sin el salto de línea. La variable admite pares `id:clave` separados por comas para rotar la firma.

En los dos sistemas ejecuta desde la raíz:

```sh
npm run desktop:build -- --features license-pilot --config src-tauri/tauri.license-pilot.conf.json
```

En macOS añade un segundo `--config` que establezca `bundle.macOS.signingIdentity` con Developer ID, `bundle.macOS.entitlements` con los permisos autorizados para el identificador del piloto y `bundle.macOS.files` con la entrada `"embedded.provisionprofile": "<ruta al perfil>"`. La compilación de prueba debe verificar el acceso al Llavero protegido en Secure Enclave y la continuidad de la clave tras actualizar con la misma identidad. [Firma de Apple](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/) · [Configuración de Tauri](https://v2.tauri.app/distribute/macos-application-bundle/)

Para probar la activación en un Mac con Secure Enclave sin una cuenta Apple Developer, compila el piloto local con las herramientas de línea de comandos de Apple.

```sh
npm run tauri build -- --debug --bundles app --features local-macos-license-pilot --config src-tauri/tauri.license-pilot.conf.json
```

El piloto local guarda las referencias cifradas de CryptoKit en el Llavero de inicio de sesión. El permiso sin conexión se cifra con AES-256-GCM y una clave derivada mediante Secure Enclave. El piloto sigue solicitando la aprobación del equipo y verificando los permisos firmados por Sites. Cierra la app antes de recompilarla. La firma ad hoc identifica cada compilación por su huella y el Llavero puede pedir autorización al abrir una versión distinta. Cada variante usa sus propias entradas del Llavero y necesita activar el equipo por separado. [Claves de CryptoKit en el Llavero](https://developer.apple.com/documentation/cryptokit/storing-cryptokit-keys-in-the-keychain)

En Windows comprueba la creación de la clave en TPM y la recuperación tras actualizar con la misma cuenta. Nexora verifica con CNG que el proveedor TPM sea de hardware y que la clave de licencia tenga prohibida la exportación. Las nuevas claves de software se limitan a firmar. Nexora guarda el estado cifrado con DPAPI en el Administrador de credenciales de la cuenta local. Al actualizar desde una versión que guardaba ese estado en la carpeta de datos, Nexora pide una comprobación en línea del permiso activo. Después, una restauración de la carpeta de datos deja intacto el estado de licencia de la cuenta.

Las nuevas claves de software de macOS se crean en el Llavero con la exportación deshabilitada. Una instalación con una clave anterior reutiliza su identidad y su vínculo con la licencia. Las claves de Secure Enclave conservan la protección vinculada al hardware.

Cada equipo nuevo requiere una aprobación explícita para la solicitud asociada a su clave y al código. El servidor comprueba posesión de esa clave y controla las plazas. El modo de protección se declara desde el cliente y el servidor no lo usa como sustituto de la aprobación ni como prueba remota del hardware. El control de reloj local detecta retrocesos durante el uso normal, con un margen de cinco minutos. La autorización se renueva en segundo plano desde el séptimo día y caduca a los 30 días.

El reloj de la licencia cuenta la suspensión y la hibernación mientras la aplicación sigue abierta. Nexora guarda la hora efectiva en el almacén protegido del sistema antes de admitir una edición y al salir normalmente, si ha avanzado. Si el guardado falla, Nexora deniega las ediciones hasta que pueda guardar la referencia. Cuando el directorio de datos admite escritura, deja allí una marca que exige comprobar el permiso al volver a abrir. Al abrir de nuevo, Nexora usa la última referencia guardada y la fecha firmada del permiso. Durante un apagado completo, el permiso sin conexión depende del reloj del equipo y de la última referencia guardada.

La comprobación nativa del protocolo en ambos sistemas se ejecuta con el siguiente comando. En macOS comprueba el formato de las firmas de Security.framework con una clave temporal. En Windows comprueba la detección de daños de DPAPI y la conservación del estado actual al restaurar la carpeta de datos.

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --features license-pilot --lib desktop::licensing
```

## Operaciones de soporte

Entra en el [panel de administración](https://nexora-licencias-piloto.esteemeditem8.chatgpt.site/admin) con tu usuario, contraseña y el código de seis dígitos de tu aplicación autenticadora. Usa la lista, la búsqueda y el filtro de estado para localizar una licencia existente.

| Operación | Datos necesarios |
|---|---|
| Registrar una venta | Referencia opaca única y número de plazas |
| Consultar una licencia | Identificador de la licencia o referencia de venta |
| Aprobar la solicitud de un equipo | Licencia y huella que muestra Nexora en ese equipo |
| Liberar un equipo perdido tras verificar la compra | Licencia y huella del equipo |
| Emitir un código adicional | Identificador de la licencia |
| Cambiar la vigencia | Último día válido en UTC o vigencia indefinida y confirmación de la referencia |
| Revocar una licencia | Selección de la licencia y confirmación de su referencia de venta |

Si se pierde la respuesta al registrar una venta, busca primero por referencia. El servidor impide duplicar la misma venta. Si se perdieron los códigos devueltos, emite códigos adicionales para las plazas que sigan pendientes.

El cliente pega el código una vez y Nexora guarda la solicitud localmente en el almacenamiento protegido. En el panel usa el filtro «Con solicitudes», abre la licencia y comprueba la huella con la que muestra el cliente antes de aprobar. Una aprobación se vincula a una sola solicitud para ese código. Al volver a comprobarla, Nexora activa el equipo y ocupa la plaza. Si cambia el equipo, su clave o el código, debe aprobarse una nueva solicitud.

Cada código admite hasta tres solicitudes vigentes. Una solicitud caduca a las 24 horas y una aprobación da 24 horas desde su confirmación para completar la activación. Puedes rechazar una solicitud individual desde la ficha de la licencia. Las plazas ya activadas siguen disponibles para sus equipos.

Un código sin usar puede iniciar la activación cuando hay una plaza libre. Si todas están ocupadas, un equipo nuevo conserva su código y puede volver a comprobarlo tras una liberación. La plaza se asigna al completar la activación. Si varias solicitudes estaban aprobadas, la primera que complete el canje ocupa la plaza libre.

En **Ajustes → Licencia**, Nexora muestra por separado la fecha de caducidad de la licencia y la del permiso sin conexión. El servidor firma ambos límites. Un permiso nuevo vence como máximo a los 30 días de su emisión y, si la licencia tiene fecha, a las 00:00 UTC del día siguiente al último día válido.

El panel conserva los cambios de vigencia en la actividad de la licencia. Las licencias anteriores se consideran indefinidas hasta que se les asigne una fecha. Al acortar una vigencia, los equipos conectados reciben el nuevo límite al comprobar la licencia. Un permiso ya emitido puede seguir vigente sin conexión hasta su propia fecha de caducidad. Las licencias con fecha requieren un cliente actualizado para obtener un permiso nuevo.

Si la activación se guardó en el servicio pero se perdió la respuesta, el mismo equipo puede recuperar la autorización con ese código mientras siga vigente. El código ya canjeado queda ligado a la clave de ese equipo.

Los códigos son credenciales. Envía cada código solo a su destinatario. El cliente puede trasladar un equipo desde la app y recuperar el mismo código tras una respuesta perdida. La revocación se aplica en Sites al confirmar. El cliente actualizado comprueba el estado antes de cada edición y aproximadamente cada 15 segundos en segundo plano. Si pierde la conexión, conserva el permiso firmado hasta que caduque o pueda volver a comprobarlo. Una revocación confirmada deja el libro en modo de consulta y exportación.

Al liberar un equipo, el servicio invalida las comprobaciones de activación, renovación o traslado pendientes de esa vinculación. Si se vuelve a aprobar el mismo equipo, el servidor valida por separado el permiso nuevo y sigue rechazando en línea los permisos anteriores.

El diálogo de liberación muestra el identificador del equipo. Si la vinculación cambia antes de confirmar, el panel actualiza la ficha y pide seleccionar de nuevo el equipo.

Si Sites devuelve un rechazo, el canal TLS no se puede autenticar o la confirmación del permiso es inválida, el cliente suspende la escritura. Un fallo de conexión o una respuesta de indisponibilidad del servidor permite seguir con un permiso sin conexión que permanezca vigente. Sustituir un libro operativo con una copia requiere autorización de escritura. Cuando el libro no abre, la recuperación de arranque sigue disponible.

Al registrar un rechazo, Nexora deja temporalmente un aviso sin credenciales en su carpeta de datos. Si el almacén protegido falla antes de guardar el cambio, el aviso exige una confirmación en línea al reabrir, incluso si queda un permiso anterior. El aviso se retira cuando el almacén protegido confirma la escritura.

Si un traslado sigue pendiente cuando el servicio ya ha retirado el registro del equipo, Nexora elimina el permiso local al recibir la confirmación y vuelve a mostrar la opción de activar. Una caída de red conserva el traslado pendiente para que el usuario pueda reintentarlo.

Al activar, Nexora comprueba que puede escribir en el almacenamiento protegido del equipo antes de enviar la prueba que ocupa la plaza.

Para rotar la clave Ed25519, distribuye primero sus dos claves públicas al piloto, publica las claves públicas correspondientes en `LEASE_PUBLIC_KEYS`, cambia `LEASE_KEY_ID` y `LEASE_PKCS8` juntos, y retira la clave anterior cuando las autorizaciones hayan caducado o se hayan renovado. Conserva `CODE_HMAC_KEY` durante una rotación normal. Si se compromete, rótala y vuelve a emitir los códigos pendientes. Una caída de red conserva los permisos vigentes. A los 30 días, solo las operaciones contables requieren renovar y el acceso de lectura, exportación y recuperación permanece disponible.

## Compilación estable con licencias

La configuración `license-stable` utiliza `com.nexora.cashbook`, la carpeta de datos y el actualizador de Nexora. Al actualizar, los libros existentes se pueden consultar y exportar mientras se activa el equipo. La primera edición requiere una autorización válida. Las instalaciones del piloto mantienen su espacio propio. Usa un código nuevo para el canal estable o completa un traslado si tu plaza está ocupada por el piloto.

Configura `NEXORA_LICENSE_URL` y `NEXORA_LICENSE_PUBLIC_KEYS` con el origen y las claves públicas del servicio autorizado. La compilación estable para macOS utiliza firma ad hoc y Secure Enclave. Las referencias de dispositivo y el permiso cifrado quedan en el Llavero de inicio de sesión. macOS puede pedir permiso de acceso al Llavero en la primera apertura de una compilación nueva. La firma de los paquetes para el actualizador sigue verificándose con la clave pública de distribución.

```sh
npm run desktop:build -- --stable-license
```

Antes de promocionar el manifiesto público, comprueba los códigos y plazas de los usuarios existentes. Valida en un Mac y un PC la actualización con un libro real de prueba, el alta, el traslado, la revocación, la caducidad sin conexión y la conservación de la identidad del equipo entre dos compilaciones firmadas. Durante ese proceso, el último instalador publicado sigue disponible para todos los usuarios.

## Validación en equipos reales

1. Emite una licencia de prueba de una plaza y pega el código en Nexora. En «Datos para soporte» anota el identificador. En la ficha del panel aprueba esa solicitud y verifica que Nexora se active automáticamente, ocupe una plaza y figure con protección «Hardware».
2. Cierra y vuelve a abrir el piloto con la misma cuenta del sistema. Comprueba que conserva la autorización. Instala una compilación actualizada con el mismo identificador y firma y verifica la misma huella de equipo.
3. Prueba la revocación en dos licencias de prueba. Con conexión, confirma la revocación e intenta guardar un movimiento. Sin conexión, comprueba que la autorización vigente permite guardar. Al reconectar, el siguiente intento de escritura debe reflejar la revocación y el libro debe seguir disponible para consulta y exportación.
4. Completa un traslado con una licencia de prueba independiente. Pega el código en el segundo equipo, aprueba su solicitud, comprueba que el primero pierde la escritura y revisa que el panel muestre una sola plaza ocupada.
