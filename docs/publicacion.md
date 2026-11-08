# Publicación y actualizaciones

## Repositorios conectados

GitHub Actions está desactivado por petición del propietario. Los archivos de flujo se conservan con activación manual únicamente; subir código o etiquetas no inicia compilaciones. La compilación y firma local y las descargas públicas funcionan de forma independiente. Para reactivarlo en el futuro, habilita los flujos desde Actions y ejecútalos manualmente.

- Código privado: https://github.com/Meth0ds/Nexora
- Distribución pública: https://github.com/Meth0ds/Nexora-releases
- Manifiesto de actualización: https://github.com/Meth0ds/Nexora-releases/releases/latest/download/latest.json

Los secretos de firma están configurados en el repositorio privado. La clave pública se incluye en la aplicación. Las claves privadas locales se conservan en la carpeta `.nexora/signing` del perfil del propietario y deben respaldarse de forma segura; no forman parte del repositorio.

El flujo de GitHub construye y firma una versión en el repositorio privado. Después se promociona el instalador al repositorio público con `node scripts/publish-release.mjs 1.0.0 --publish`, usando una sesión de GitHub CLI con acceso a ambos repositorios. Este paso evita guardar en Actions un token de acceso amplio a la cuenta. Sin `--publish`, la promoción queda como borrador para revisión. El script publica los artefactos que encuentre en la carpeta (instalador de Windows y su firma, paquete `Nexora.app.tar.gz` de macOS y su firma, y el `.dmg` si está presente) y fusiona las plataformas en el `latest.json` existente, de modo que publicar macOS no elimina la entrada de Windows ni al contrario. Si la versión ya está publicada, sustituye sus artefactos sin cambiar el número de versión.

El instalador local se puede compilar y usar sin GitHub. La conexión a un canal de distribución requiere un repositorio real y una clave de firma; esos valores no se pueden deducir del proyecto vacío.

## Preparación del repositorio

1. Sube el código a un repositorio de GitHub. Si el código es privado, utiliza un repositorio público de distribución o un servidor HTTPS para los instaladores; no incluyas credenciales privadas en la aplicación.
2. Protege la rama principal y crea el entorno `production` para el flujo de publicación.
3. Genera una clave del actualizador mediante `node scripts/npm.mjs exec -- tauri signer generate`. Guarda la clave privada fuera del repositorio y conserva una copia segura.
4. Configura los secretos `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
5. Configura las variables `NEXORA_UPDATER_PUBLIC_KEY` y `NEXORA_UPDATER_ENDPOINT`. Para Releases públicas, el endpoint tiene la forma `https://github.com/PROPIETARIO/REPOSITORIO/releases/latest/download/latest.json`.

El script `scripts/configure-updater.mjs` valida HTTPS y genera una configuración adicional que activa artefactos de actualización firmados. El flujo falla si falta esa configuración; no sustituye la firma por un mecanismo inseguro.

## Publicar

Actualiza de forma coherente la versión en `package.json`, su lockfile, `src-tauri/Cargo.toml`, su lockfile y `src-tauri/tauri.conf.json`. Ejecuta las pruebas y crea una etiqueta `v1.0.1`, por ejemplo. El flujo `Instalador firmado` crea un borrador con instalador, firma y manifiesto. Revisa el borrador y publica cuando corresponda.

Para código y distribución en repositorios distintos, adapta `owner`, `repo` y el token de publicación del paso `tauri-action` al repositorio de distribución. El token debe tener únicamente los permisos necesarios para escribir Releases allí.

En macOS hay dos artefactos: el `.dmg` para instalación manual y `Nexora.app.tar.gz` para el actualizador, que además necesita su `.sig` y una entrada `darwin-aarch64` en el manifiesto. Se generan juntos con `TAURI_SIGNING_PRIVATE_KEY=<ruta o contenido> TAURI_SIGNING_PRIVATE_KEY_PASSWORD=<password> npm run desktop:build -- --config src-tauri/tauri.release.conf.json`. Si la clave privada no corresponde a la `pubkey` de `tauri.conf.json`, la aplicación rechaza la actualización.

La clave del actualizador verifica paquetes; no sustituye un certificado Authenticode de Windows ni un certificado de desarrollador de Apple. La firma del actualizador es independiente de la firma de Apple: una aplicación sin certificado Apple se actualiza igual, aunque su primera apertura en otro Mac requiere clic derecho → Abrir. El instalador local generado en desarrollo no contiene una firma Authenticode.

## Compatibilidad de datos

Las migraciones SQL se incorporan de forma incremental. Debe conservarse una copia consistente antes de aplicar una migración sobre un libro existente y detener la apertura si la migración falla. No modifiques una migración ya distribuida: añade otra. Las versiones con un esquema posterior se rechazan en versiones antiguas de la aplicación.

Comprueba una actualización sobre una copia de datos de la versión anterior antes de publicar, incluida la restauración. Las copias y datos deben permanecer separados del directorio instalado.

## Validación desde Codex Desktop en Windows

El proceso de Codex instalado como paquete puede redirigir AppData y el registro de sus procesos hijos a su caché de paquete. Una instalación y lectura del registro desde ese contexto no demuestra que se haya actualizado la instalación que utiliza el propietario. Antes de dar la instalación por comprobada, abrirla desde el Explorador de Windows y verificar versión, negocio y movimientos existentes. No copiar una base vacía de la caché sobre el libro del propietario ni cambiar la ruta de datos de Nexora para compensar esta diferencia del entorno de pruebas.
