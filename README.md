# Nexora

Aplicación de escritorio con compilaciones para Windows 11 x64 y macOS en Apple Silicon. El objetivo mínimo de macOS 12 está pendiente de validación en Monterey. Controla efectivo de un fondo común; las cajas 1, 2, 3, 10 y 11 identifican la procedencia de la recaudación. No calcula saldos individuales de cajas ni gestiona tarjetas, bancos o contabilidad fiscal.

## Usar la aplicación

Descarga la última versión desde [Nexora Releases](https://github.com/Meth0ds/Nexora-releases/releases/latest) o utiliza el instalador de la carpeta `Entrega`. El asistente solicita negocio, cajas, apertura y carpeta de copias. El instalador de Windows incluye WebView2 para permitir instalar sin conexión.

En **Ajustes → Aplicación**, Nexora comprueba nuevas versiones, muestra las novedades y permite descargarlas con progreso. El paquete se verifica y se crea una copia antes de instalar. Los fallos de red o firma no impiden seguir trabajando. La instalación deja un registro de eventos en `updates.log`, junto a la base de datos. Los workflows de GitHub Actions se ejecutan manualmente; el canal de descargas funciona de forma independiente.

Consulta [la guía de uso](docs/guia-de-uso.md), [la arquitectura](docs/architecture.md), [la publicación de versiones](docs/publicacion.md) y [la matriz de compatibilidad y validación](docs/compatibilidad-plataformas.md).

## Desarrollo

Requisitos comunes: Node.js 22.22.3 o 24.15 o posterior compatible con Angular 22 y Rust estable. Windows requiere MSVC x64, Visual Studio Build Tools con C++ y Windows SDK. macOS requiere Apple Silicon y Xcode Command Line Tools. El repositorio incluye un lanzador que puede usar el npm portátil de `.tools` si no hay npm global.

```powershell
node scripts/npm.mjs ci
node scripts/npm.mjs run prepare:pdfium
node scripts/npm.mjs run desktop
```

Para compilar el instalador:

```powershell
node scripts/npm.mjs run desktop:build
```

El lanzador fija el destino según el sistema: `x86_64-pc-windows-msvc` o `aarch64-apple-darwin`. La salida queda en `src-tauri/target/<destino>/release/bundle/`: `nsis/` en Windows y `macos/` / `dmg/` en macOS. Rust debe estar en PATH; si hace falta, añade `$env:USERPROFILE\.cargo\bin` para esa terminal.

## Comprobaciones

```powershell
node scripts/npm.mjs test
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --lib --tests
node scripts/npm.mjs exec -- playwright install chromium
node scripts/npm.mjs run test:e2e
```

Para comprobar el canal público mediante el actualizador real (descarga el instalador completo sin ejecutarlo ni modificar datos):

```powershell
cargo run --manifest-path src-tauri/Cargo.toml --features verify-updater --example check_public_update
```

Este ejemplo necesita que exista una versión pública posterior a 1.0.0. Solo la opción explícita `verify-updater` compila el runtime de prueba; no se incluye en la aplicación distribuida.

Las pruebas de interfaz usan el mismo motor Rust mediante un puente HTTP que solo escucha en loopback y utiliza una base temporal independiente. Ese puente no forma parte del ejecutable instalado. La vista web sin puente es una demostración de solo lectura y no guarda datos financieros.

## Datos y recuperación

El identificador estable es `com.nexora.cashbook`. La base está en la carpeta de datos de esa aplicación dentro del perfil del usuario en cada sistema, separada del ejecutable. Los importes se guardan como enteros en céntimos y se transmiten como cadenas. Las copias son bases SQLite completas y verificadas; una exportación PDF, Excel o CSV no es una copia restaurable.

La instalación local funciona sin un servidor de actualizaciones. Para distribuir futuras versiones hay que configurar el repositorio y las claves descritas en la guía de publicación. No se han incluido credenciales ni una URL ficticia.

## Interfaz 1.1

Angular 22, Angular Material 3 y CDK. Componentes standalone, formularios reactivos y servicios con signals. El mes actual se abre con todos sus movimientos; las entradas y salidas se registran en un panel lateral, con diálogo adaptable en ventanas estrechas. La densidad compacta se guarda como preferencia visual. Informes y su motor PDF se cargan bajo demanda.

## Experiencia 1.2

Libro compacto con cabecera fija, búsqueda y filtros automáticos, flechas de mes, revisión de selección y vista previa PDF automática. Debe muestra salidas y Haber entradas. La consulta aplicada se conserva si falla la siguiente lectura; los botones de icono mantienen el dibujo centrado en su círculo de hover.

## Diseño 1.3

Tema claro propio de Nexora sobre Angular Material 3, con cabecera azul tinta, acentos turquesa y libro centrado en la lectura. El tema, los estilos por pantalla y las reglas compartidas de accesibilidad están separados. Los iconos SVG Material Symbols se incluyen localmente con su licencia.

La fecha para una nueva operación se elige explícitamente desde las acciones de la jornada; desplegarla solo cambia su visibilidad. En Ajustes → Aplicación se muestran los atajos de teclado. Los informes adaptan sus opciones y vista previa a ventanas pequeñas.
