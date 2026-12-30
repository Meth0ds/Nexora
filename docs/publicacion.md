# Publicación y actualizaciones

## Un solo repositorio

GitHub Actions está desactivado por petición del propietario. Los archivos de flujo se conservan con activación manual únicamente; subir código o etiquetas no inicia compilaciones. La compilación y firma local y las descargas públicas funcionan de forma independiente. Para reactivarlo en el futuro, habilita los flujos desde Actions y ejecútalos manualmente.

- Código, instaladores y actualizaciones: https://github.com/Meth0ds/Nexora
- Manifiesto de actualización: https://github.com/Meth0ds/Nexora/releases/latest/download/latest.json
- Aviso para las versiones instaladas hasta la 1.7.8: https://github.com/Meth0ds/Nexora-releases

**No borres, archives ni hagas privado `Nexora-releases`.** Las versiones hasta la 1.7.8 solo buscan ahí. Al publicar, el script crea en él una versión que contiene únicamente `latest.json`, con los enlaces a los paquetes de este repositorio. La política firmada caduca a los 90 días, así que ese aviso debe renovarse con cada publicación. Los instaladores anteriores a la unión permanecen en su sitio.

Si la publicación termina pero falla el aviso, repite solo ese paso con `node scripts/publish-release.mjs <versión> --legacy`.

Los secretos de firma están configurados en el repositorio y no son visibles aunque el código sea público. La variable `NEXORA_UPDATER_ENDPOINT` debe contener el manifiesto de este repositorio antes de usar el flujo de instaladores. La clave pública se incluye en la aplicación. Las claves privadas locales se conservan en la carpeta `.nexora/signing` del perfil del propietario y deben respaldarse de forma segura; no forman parte del repositorio.

El flujo de GitHub construye y firma una versión en un borrador con la etiqueta `candidate-v<versión>`, que solo ven los propietarios y nunca se publica. La versión pública usa `v<versión>`, que debe existir en GitHub antes de publicar. El instalador se promociona con `node scripts/publish-release.mjs 1.0.0 --publish`, usando una sesión de GitHub CLI con acceso a los dos repositorios. Sin `--publish`, la promoción queda como borrador para revisión. El script verifica la firma criptográfica de todos los paquetes locales y los del manifiesto previo, y conserva ambas plataformas en el borrador. Una consulta de GitHub fallida o un manifiesto inválido detiene el proceso. Las versiones publicadas son inmutables: hay que incrementar la versión para distribuir cambios. Los binarios y firmas se suben y se descargan para comprobar sus bytes antes de subir `latest.json`, que se promociona al final. `--publish` exige que existan Windows x64 y macOS Apple Silicon en el mismo manifiesto.

El instalador local se puede compilar y usar sin GitHub. La conexión a un canal de distribución requiere un repositorio real y una clave de firma; esos valores no se pueden deducir del proyecto vacío.

## Preparación del repositorio

1. Sube el código a un repositorio público de GitHub. No incluyas credenciales privadas en la aplicación.
2. Protege la rama principal y crea el entorno `production` para el flujo de publicación.
3. Genera una clave del actualizador mediante `node scripts/npm.mjs exec -- tauri signer generate`. Guarda la clave privada fuera del repositorio y conserva una copia segura.
4. Configura los secretos `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
5. Configura las variables `NEXORA_UPDATER_PUBLIC_KEY` y `NEXORA_UPDATER_ENDPOINT`. Para Releases públicas, el endpoint tiene la forma `https://github.com/PROPIETARIO/REPOSITORIO/releases/latest/download/latest.json`.

El script `scripts/configure-updater.mjs` valida HTTPS y genera una configuración adicional que activa artefactos de actualización firmados. El flujo falla si falta esa configuración; no sustituye la firma por un mecanismo inseguro.

## Publicar

Actualiza de forma coherente la versión en `package.json`, su lockfile, `src-tauri/Cargo.toml`, su lockfile y `src-tauri/tauri.conf.json`. Ejecuta las pruebas y crea una etiqueta `v1.0.1`, por ejemplo. El flujo manual de instaladores compila en Windows x64 y macOS Apple Silicon y crea un borrador privado con instaladores, firmas y manifiesto. Revisa el borrador y publica cuando corresponda.

En macOS hay dos artefactos: `Nexora_<versión>_aarch64.dmg` para instalación manual y `Nexora.app.tar.gz` para el actualizador. La promoción normaliza el segundo como `Nexora_<versión>_aarch64.app.tar.gz`, con su `.sig` y una entrada `darwin-aarch64` en el manifiesto. El `.dmg` es obligatorio cuando se incorpora un paquete macOS. Se generan juntos con `TAURI_SIGNING_PRIVATE_KEY=<ruta o contenido> TAURI_SIGNING_PRIVATE_KEY_PASSWORD=<password> npm run desktop:build -- --config src-tauri/tauri.release.conf.json`. Si la clave privada no corresponde a la `pubkey` de `tauri.conf.json`, la aplicación rechaza la actualización.

La clave del actualizador verifica paquetes; no sustituye un certificado Authenticode de Windows ni un certificado de desarrollador de Apple. La firma del actualizador es independiente de la firma de Apple: una aplicación sin certificado Apple se actualiza igual, aunque la primera apertura descargada puede requerir autorización del usuario mediante Abrir o Ajustes del Sistema → Privacidad y seguridad. No se desactiva Gatekeeper desde scripts. El instalador local generado en desarrollo no contiene una firma Authenticode.

## Compatibilidad de datos

Las migraciones SQL se incorporan de forma incremental. Debe conservarse una copia consistente antes de aplicar una migración sobre un libro existente y detener la apertura si la migración falla. No modifiques una migración ya distribuida: añade otra. Las versiones con un esquema posterior se rechazan en versiones antiguas de la aplicación. Cada migración ascendente asigna su número a `PRAGMA user_version`. Las copias con un historial de migraciones que coincide con un tramo inicial del actual se actualizan en un SQLite temporal. Se conserva intacto el archivo de origen y se rechazan historiales incompletos, desconocidos o con huellas diferentes.

Comprueba una actualización sobre una copia de datos de la versión anterior antes de publicar, incluida la restauración. Las copias y datos deben permanecer separados del directorio instalado.

## Validación desde Codex Desktop en Windows

El proceso de Codex instalado como paquete puede redirigir AppData y el registro de sus procesos hijos a su caché de paquete. Una instalación y lectura del registro desde ese contexto no demuestra que se haya actualizado la instalación que utiliza el propietario. Antes de dar la instalación por comprobada, abrirla desde el Explorador de Windows y verificar versión, negocio y movimientos existentes. No copiar una base vacía de la caché sobre el libro del propietario ni cambiar la ruta de datos de Nexora para compensar esta diferencia del entorno de pruebas.

## Preflight y promoción segura

Ejecuta `npm run check:versions`, `npm run test:scripts` y las pruebas de la aplicación antes de empaquetar. El primer comando exige la misma versión en npm, Tauri, Cargo y ambos lockfiles. `npm run desktop:build` fija la arquitectura admitida y, en macOS, `MACOSX_DEPLOYMENT_TARGET=12.0`. Tauri aplica automáticamente `tauri.macos.conf.json`, con `.app`, `.dmg` y firma ad hoc.

Para añadir cada plataforma al mismo borrador público, ejecuta la promoción sin `--publish`. Se permite preparar Windows o macOS por separado; antes de publicar deben estar ambas. Si existe un borrador con archivos pero sin manifiesto válido, se detiene para revisar su estado en lugar de adivinar qué paquetes son fiables. Los ficheros locales no se borran ni se renombran: el script trabaja en una carpeta temporal y limpia únicamente esa carpeta.

La verificación usa la clave pública configurada en la aplicación, comprueba el identificador de clave, la firma Ed25519/Ed25519 prehash y el comentario firmado del formato minisign. No basta con que exista un archivo `.sig`. No se necesitan claves privadas para verificar ni para promocionar paquetes ya firmados.

Los workflows siguen siendo manuales. Compilar en el runner macOS 15 no prueba que el binario funcione en macOS 12: esa aceptación necesita el sistema mínimo real. Consulta la matriz de compatibilidad antes de declarar una entrega completa.

El runner macOS usa la etiqueta `macos-15` de Apple Silicon de la [referencia oficial de runners de GitHub](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). La matriz fija además el target Rust `aarch64-apple-darwin`.

Genera el archivo del actualizador de macOS con `createUpdaterArtifacts: true` en Tauri. El `tar` de macOS puede producir entradas AppleDouble `._*` que no aparecen en su listado normal y que impiden al actualizador aplicar el paquete. El publicador comprueba la estructura con Python 3 antes de subir los paquetes. El verificador extrae el archivo quitando el directorio raíz como hace Tauri, comprueba la versión y el ejecutable, y rechaza las entradas `._*`. En macOS verifica también la firma del bundle extraído con `codesign`.

## Paquetes de actualización y prueba previa

En Windows x64 conserva el instalador completo `Nexora_<versión>_x64-setup.exe` para la instalación manual sin conexión. Tras compilarlo y firmarlo, ejecuta `node scripts/bundle-windows-update.mjs` en el mismo entorno de firma. El script reutiliza el ejecutable y genera `Nexora_<versión>_x64-update.exe` con el asistente de instalación de WebView2. El manifiesto de las nuevas versiones apunta al paquete compacto. Conserva los dos archivos y sus firmas correspondientes. Si falta WebView2, utiliza el instalador completo sin conexión.

Antes de publicar, ensaya dos saltos con perfiles sintéticos y una clave de prueba independiente. El primero debe abrir un libro de la 1.6.4 con el instalador nuevo. El segundo debe partir de esa instalación y aplicar un paquete de versión superior desde la aplicación. Comprueba el ejecutable instalado, la reapertura, el catálogo, las columnas originales de cada tabla, la integridad SQLite y las copias de recuperación. Un ensayo con un paquete precargado solo cubre la verificación y aplicación local. Prueba también la descarga HTTPS del manifiesto y del paquete firmado antes de distribuir.

## Candidatos desde la 1.7.3

Si la clave no está en este equipo, compila aquí y firma en GitHub con el flujo manual **Firmar instaladores compilados fuera de GitHub**. Sube al borrador `candidate-v<versión>` los paquetes sin firmar y un archivo `SHA256SUMS` con sus huellas, e inicia el flujo en main con la versión y el SHA-256 de ese archivo. El flujo solo firma si cada archivo coincide, comprueba las firmas con la clave pública de Nexora y añade al borrador las firmas y la política.

El flujo manual **Validar instaladores firmados en Windows** se inicia en main con las versiones candidata y anterior, sin prefijo v. Usa el borrador `candidate-v<versión>`, que contiene los dos instaladores, sus firmas y un archivo de prueba llamado synthetic.sqlite del esquema 8 generado por create_v164_installer_profile. Usa exclusivamente datos ficticios con la ruta de copias sustituida por una ruta de prueba. El trabajo no requiere la clave privada. Instala la versión anterior, comprueba los datos, aplica el paquete ligero con el registro del intento simulado y compara la primera apertura y el ejecutable con el instalador completo. El borrador incluye también Nexora-motor-pruebas.exe, las pruebas de la biblioteca compiladas con `cargo xwin test --no-default-features --lib --no-run` y el mismo OpenSSL que el instalador. El flujo las ejecuta para comprobar los libros cifrados en Windows. En macOS usa scripts/smoke-macos.py con --fixture, --catalog, --upgrade, --from-version y --handoff sobre el paquete final.

Para publicar con scripts/publish-release.mjs, proporciona TAURI_SIGNING_PRIVATE_KEY_PATH y TAURI_SIGNING_PRIVATE_KEY_PASSWORD mediante el entorno de firma local. El publicador genera una política firmada con la misma identidad del canal estable. NEXORA_ROLLOUT indica el porcentaje de equipos admitidos, 100 por defecto. NEXORA_REVOKED=true bloquea el candidato para clientes compatibles que reciban esa política. La secuencia se basa en los segundos UTC y la vigencia es de 90 días. Mantén el reloj de publicación sincronizado. Antes del vencimiento conviene proporcionar una versión posterior para quienes sigan en una versión más antigua.

Los clientes anteriores a la 1.7.3 solo entienden la firma del paquete. No uses la política para limitar su acceso. La distribución mediante releases inmutables tampoco permite retirar de inmediato un paquete ya almacenado sin conexión. Ante una incidencia, detén la promoción y distribuye una corrección de versión superior. Conserva los hashes del candidato, la referencia exacta del código y los resultados de ambos sistemas. Verifica los paquetes descargados y la política del canal público después de la promoción.

## Rescate sin iniciar Nexora

Con Python 3.10 o posterior, ejecuta `python3 scripts/rescue-book.py` para localizar copias del perfil estable. Usa `--perfil` para otra carpeta de datos. Con `--copia ARCHIVO --destino CARPETA` se crea una carpeta independiente con una réplica verificada byte a byte y, si la copia es reciente, la carpeta `adjuntos` con sus comprobantes. Selecciona solo copias terminadas. Para SQLite se comprueban integridad y referencias. Para una copia cifrada se reconoce el contenedor y la validación del contenido se hace en Nexora al desbloquearla. Reinstala una versión compatible y ensaya la recuperación en otro perfil. Conserva los archivos actuales y contrasta movimientos posteriores antes de sustituir ningún libro.

## Rescate desde la versión 1.7.4

Genera los dos paquetes independientes siguiendo [la guía de Rescate](../rescue/README.md). En macOS comprueba la firma del paquete con `codesign --verify --deep --strict` y crea el ZIP con `ditto -c -k --sequesterRsrc --keepParent`. Para compilaciones locales sin identidad de Apple, firma el paquete completo con `codesign --force --sign -` antes de comprimirlo.

Copia los archivos a `src-tauri/rescue/` y añade a la configuración de empaquetado de Tauri los recursos de la plataforma correspondiente. Mantén esta lista tanto al compilar como al empaquetar el instalador ligero.

- Windows · `"resources":["resources/*","rescue/Nexora-Rescate-Windows-x64.exe"]`
- macOS · `"resources":["resources/*","rescue/Nexora-Rescate-macOS-arm64.zip"]`

Incluye los mismos dos archivos en el directorio de distribución, firmados individualmente con el firmante de Tauri y la versión de la entrega en `--app-version`. El publicador comprueba ambas firmas y vuelve a descargar los archivos para cotejarlos. Las entradas de plataformas de `latest.json` apuntan exclusivamente a Nexora. Antes de publicar, compara cada herramienta incluida en el instalador con la descarga independiente y ejecuta la validación del borrador de Windows.
