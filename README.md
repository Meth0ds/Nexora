# Nexora

Nexora es una aplicación de escritorio para controlar el efectivo de un negocio. Registra entradas, salidas, recaudaciones y arqueos en un libro de caja con importes exactos en céntimos. La información se guarda en el equipo.

## Instalar y empezar

Descarga el instalador de **Windows 11 x64** o **macOS con Apple Silicon**. El instalador de Windows incluye WebView2 para instalar sin conexión. La matriz de compatibilidad recoge las versiones del sistema y su estado de validación. [Instaladores](https://github.com/Meth0ds/Nexora/releases/latest) · [Compatibilidad](docs/compatibilidad-plataformas.md)

El asistente de apertura solicita el nombre del negocio, la fecha, el efectivo inicial, las cajas y la carpeta de copias. Las instalaciones existentes conservan el libro y su configuración al actualizar. [Guía de uso](docs/guia-de-uso.md)

- Consulta el libro por mes, por rango de fechas o por día. Guarda consultas y compara periodos.
- Registra recaudaciones de una o varias cajas, duplica movimientos, programa recurrencias y adjunta comprobantes.
- Revisa arqueos, cierres, saldos e historial de cambios. Importa movimientos desde CSV o Excel y exporta informes a PDF, Excel o CSV.
- Ajusta la densidad visual, cambia entre tema claro y oscuro y consulta los atajos desde Ajustes.

## Protección y recuperación

Puedes proteger el libro con contraseña y clave de emergencia. Nexora cifra la base SQLite y sus copias con SQLCipher. El bloqueo puede activarse por inactividad o al bloquear la sesión del sistema. Guarda la clave de emergencia por separado y conserva una copia verificada en otra unidad.

Una copia del libro puede restaurarse en otro equipo. Antes de confirmar, Nexora presenta la copia comprobada y su fecha. Usa las exportaciones PDF, Excel o CSV para compartir informes y las copias de Nexora para recuperar el libro. [Copias y restauración](docs/guia-de-uso.md#copias-y-restauración)

## Desarrollo

El frontend usa **Angular**, **Angular Material** y TypeScript. **Rust** y **Tauri** integran la aplicación de escritorio, el motor SQLite y las operaciones nativas. [Arquitectura](docs/architecture.md)

Usa una versión de Node.js compatible con Angular 22 y Rust estable. En Windows necesitas MSVC, las herramientas de C++ y el SDK de Windows. En macOS necesitas las herramientas de línea de comandos de Xcode.

```sh
node scripts/npm.mjs ci
node scripts/npm.mjs run prepare:pdfium
node scripts/npm.mjs run desktop
```

Los datos de desarrollo y de las pruebas se pueden validar con un libro temporal mediante el puente de pruebas local.

```sh
node scripts/npm.mjs run check:versions
node scripts/npm.mjs run test:scripts
node scripts/npm.mjs run lint
node scripts/npm.mjs run format:check
node scripts/npm.mjs test
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --lib --tests
node scripts/npm.mjs exec -- playwright install chromium
node scripts/npm.mjs run test:e2e
```

En macOS también puedes ejecutar `npm run test:webkit` después de instalar WebKit con Playwright y generar el frontend.

## Compilación y publicación

`npm run desktop:build` genera el paquete para la arquitectura del equipo. Los paquetes se guardan en `src-tauri/target/<destino>/release/bundle/`. El proceso de publicación verifica los instaladores y la firma del actualizador antes de publicar el manifiesto. [Rescate de libros](rescue/README.md) · [Cambios de 1.8.0](docs/releases/1.8.0.md) · [Cambios de 1.7.8](docs/releases/1.7.8.md) · [Cambios de 1.7.7](docs/releases/1.7.7.md) · [Cambios de 1.7.6](docs/releases/1.7.6.md) · [Cambios de 1.7.5](docs/releases/1.7.5.md) · [Cambios de 1.7.4](docs/releases/1.7.4.md) · [Cambios de 1.7.3](docs/releases/1.7.3.md) · [Cambios de 1.7.2](docs/releases/1.7.2.md) · [Cambios de 1.7.1](docs/releases/1.7.1.md) · [Cambios de 1.7.0](docs/releases/1.7.0.md) · [Guía de publicación](docs/publicacion.md) · [Historial de versiones](https://github.com/Meth0ds/Nexora/releases)

Puedes verificar la descarga pública mediante el actualizador real sin instalar el paquete.

```sh
cargo run --manifest-path src-tauri/Cargo.toml --locked --features verify-updater --example check_public_update
```
