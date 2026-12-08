# Nexora

Nexora es una aplicación de escritorio para controlar el efectivo de un negocio. Registra entradas, salidas, recaudaciones y arqueos en un libro de caja con importes exactos en céntimos. La información se guarda en el equipo.

## Instalar y empezar

Descarga el instalador de **Windows 11 x64** o **macOS con Apple Silicon** en [Nexora Releases](https://github.com/Meth0ds/Nexora-releases/releases/latest). El instalador de Windows incluye WebView2 para instalar sin conexión. Consulta el estado de validación de cada plataforma en la [matriz de compatibilidad](docs/compatibilidad-plataformas.md).

El asistente de apertura solicita el nombre del negocio, la fecha, el efectivo inicial, las cajas y la carpeta de copias. Las instalaciones existentes conservan el libro y su configuración al actualizar. [Guía de uso](docs/guia-de-uso.md)

- Consulta el libro por mes o usa la vista por día para recorrer los movimientos de cada jornada.
- Registra recaudaciones de una o varias cajas, duplica movimientos frecuentes y usa plantillas.
- Revisa arqueos, saldos e historial de cambios. Exporta informes a PDF, Excel o CSV.
- Ajusta la densidad visual, cambia entre tema claro y oscuro y consulta los atajos desde Ajustes.

## Protección y recuperación

Puedes proteger el libro con contraseña y clave de emergencia. Nexora cifra la base SQLite y sus copias con SQLCipher. El bloqueo puede activarse por inactividad o al bloquear la sesión del sistema. Guarda la clave de emergencia por separado y conserva una copia verificada en otra unidad.

Una copia del libro incluye sus datos y puede restaurarse en otro equipo. Antes de confirmar, Nexora presenta la copia comprobada y su fecha. Los PDF, archivos Excel y CSV sirven para compartir o consultar informes. Para recuperar el libro utiliza una copia de Nexora. [Guía de copias y restauración](docs/guia-de-uso.md#copias-y-restauración)

## Licencias

Una compilación con licencia solicita un código de activación en el equipo. La aprobación se realiza una vez desde el panel y cada equipo autorizado ocupa una plaza. **Ajustes → Licencia** muestra la vigencia, las plazas y el límite del permiso sin conexión.

Un permiso vigente permite editar sin conexión durante el plazo firmado. Cuando la autorización vence o se revoca, puedes seguir consultando y exportando el libro. El servicio de activación recibe datos de licencia y la clave pública del equipo. El contenido del libro y su contraseña permanecen en el equipo. [Protocolo y operaciones del panel](docs/licencias.md)

## Desarrollo

El frontend usa **Angular**, **Angular Material** y TypeScript. **Rust** y **Tauri** integran la aplicación de escritorio, el motor SQLite y las operaciones nativas. [Arquitectura](docs/architecture.md)

Usa Node.js compatible con Angular 22 y Rust estable. En Windows necesitas MSVC, las herramientas de C++ y el SDK de Windows. En macOS necesitas las herramientas de línea de comandos de Xcode.

```sh
node scripts/npm.mjs ci
node scripts/npm.mjs run prepare:pdfium
node scripts/npm.mjs run desktop
```

Para validar cambios en el frontend, el motor de datos y el cliente de licencias:

```sh
node scripts/npm.mjs run check:versions
node scripts/npm.mjs run test:scripts
node scripts/npm.mjs test
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --lib --tests
cargo test --manifest-path src-tauri/Cargo.toml --locked --features license-stable --lib
node scripts/npm.mjs exec -- playwright install chromium
node scripts/npm.mjs run test:e2e
```

Las pruebas de interfaz usan datos ficticios y un puente local de desarrollo. En macOS también puedes ejecutar `npm run test:webkit` después de instalar WebKit con Playwright y generar el frontend.

## Compilación y publicación

`npm run desktop:build` selecciona la arquitectura del equipo. Para preparar los instaladores del canal estable con licencia, configura el servicio de activación y la firma del actualizador y ejecuta `npm run desktop:build -- --stable-license`. Los paquetes se generan en `src-tauri/target/<destino>/release/bundle/`. El proceso de publicación comprueba los paquetes antes de promocionar el manifiesto. [Guía de publicación](docs/publicacion.md) · [Historial de versiones](https://github.com/Meth0ds/Nexora-releases/releases)

Puedes verificar la descarga pública mediante el actualizador real sin instalar el paquete:

```sh
cargo run --manifest-path src-tauri/Cargo.toml --locked --features verify-updater --example check_public_update
```
