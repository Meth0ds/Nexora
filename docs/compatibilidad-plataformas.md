# Compatibilidad y validación Windows/macOS

Alcance acordado el 17 de noviembre de 2026: Windows 11 x64 y macOS en Apple Silicon con mínimo objetivo 12, pendiente de certificación en Monterey. Mac Intel y Windows ARM64 nativo quedan fuera de esta entrega. Identificador estable: `com.nexora.cashbook`. Misma contabilidad en céntimos y formato de copia SQLite en los dos sistemas.

## Compilar

- Común: Node compatible con Angular 22, `npm ci`, Rust estable y `npm run check:versions`.
- Windows: MSVC x64, Build Tools C++, Windows SDK y `npm run prepare:pdfium`. El archivo fijado de PDFium se verifica y la DLL se compara con una extracción comprobada incluso si ya existe.
- macOS: Apple Silicon y Xcode Command Line Tools. Se usa PDFKit del sistema y no se descarga PDFium.
- `npm run desktop:build` genera NSIS en Windows y `.app`/`.dmg` en macOS. La arquitectura y el mínimo de macOS se fijan en el lanzador. Para crear actualizaciones, generar primero la configuración con `node scripts/configure-updater.mjs` y pasar `--config src-tauri/tauri.release.conf.json` al mismo comando.

No se incluyen certificados Authenticode o Developer ID ni notarización. macOS usa firma ad hoc. La firma del actualizador sigue siendo obligatoria e independiente. Validar la primera apertura con el archivo realmente descargado y sus avisos del sistema; no eliminar la cuarentena ni desactivar las protecciones para dar la prueba por válida.

## Matriz de aceptación nativa

| Prueba                                                              | Windows 11 x64 | macOS mínimo 12 Apple Silicon | macOS actual Apple Silicon |
| ------------------------------------------------------------------- | -------------- | ----------------------------- | -------------------------- |
| Instalación limpia con cuenta sin privilegios                       | Pendiente      | Pendiente                     | Pendiente                  |
| Primera apertura de instalador descargado sin certificado comercial | Pendiente      | Pendiente                     | Pendiente                  |
| Actualización desde versión anterior conserva todas las tablas      | Pendiente      | Pendiente                     | Sustitución manual 1.5.2 verificada |
| Abrir, minimizar, segunda instancia, cerrar, reabrir y salir        | Pendiente      | Pendiente                     | Pendiente                  |
| Libro, formularios, filtros y selección con teclado                 | Pendiente      | Pendiente                     | Pendiente                  |
| Exportar PDF, CSV y XLSX a rutas Unicode y con espacios             | Pendiente      | Pendiente                     | Verificado en 1.5.2         |
| Impresión A4/A3, orientación, intervalo, cancelación y reintento    | Pendiente      | Pendiente                     | Pendiente                  |
| Impresión física con impresora del negocio                          | Pendiente      | Pendiente                     | Pendiente                  |
| Copia y restauración, unidad desconectada y destino sin permisos    | Pendiente      | Pendiente                     | Pendiente                  |
| Restauración cruzada Windows ↔ macOS conserva saldos e historial    | Pendiente      | Pendiente                     | Pendiente                  |
| Actualización inválida, red interrumpida y fallo de copia           | Pendiente      | Pendiente                     | Pendiente                  |

Cada resultado debe incluir versión/hash del paquete, versión del sistema, arquitectura, pasos, resultado y ubicación de la evidencia. Un build o E2E de navegador no sustituye una prueba de aplicación instalada. Un runner macOS reciente tampoco valida macOS 12.

## Datos y restauración cruzada

Los datos permanecen en la carpeta de la aplicación del usuario, separados del ejecutable. Copiar una copia verificada mediante las acciones de la aplicación; no trasladar un fichero SQLite activo ignorando WAL/SHM. Al restaurar en otro equipo, conservar el destino de copias del receptor para evitar que una ruta Windows se reutilice en macOS o al revés. Comparar movimientos, miembros, asignaciones y saldos exactos; el historial añade la restauración y cualquier adaptación local documentada.

### Prueba pendiente en Windows 11 x64

1. Con un perfil de prueba, configura una carpeta de copias local en Windows. Crea en macOS otro libro ficticio con un cobro repartido entre dos cajas y genera una copia desde Ajustes.
2. Lleva esa copia a Windows y colócala en una ruta larga con espacios y caracteres Unicode. Inspecciónala y restáurala desde Ajustes. Tras reiniciar, compara el importe exacto, los dos repartos, el historial y el saldo de cada caja. Comprueba que la carpeta de copias configurada en Windows sigue seleccionada.
3. Genera una nueva copia en Windows y restáurala en el perfil de prueba de macOS. Repite la comparación y verifica que se conserva la carpeta local de macOS.
4. En Windows, prueba con una carpeta de solo lectura y con una unidad extraíble desconectada. Comprueba que la copia falla sin publicar un archivo parcial ni modificar el libro. Recupera el acceso y reintenta.

La prueba automatizada de permisos usa una carpeta temporal NTFS. Comprueba que el sistema deniega la escritura, que la copia fallida deja intacto el libro y que se puede generar una copia después de retirar la restricción.

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --test accounting windows_backup_acl_denies_new_files_without_changing_the_book -- --exact
```

La prueba de intercambio permite repetir los controles de persistencia con archivos generados en ambos sistemas. En macOS, genera el archivo ficticio con esta orden.

```sh
NEXORA_QA_BACKUP_OUTPUT="$PWD/.tools/qa/intercambio-macos" cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --test accounting exchange_backup_between_platforms -- --ignored --exact --nocapture
```

Transfiere el archivo que muestra la prueba y pásalo como entrada en Windows. El test verifica el saldo y el reparto tras reabrir el libro, el historial del movimiento, el destino de copias del receptor y que el archivo original sigue intacto.

```powershell
$env:NEXORA_QA_BACKUP_INPUT = "C:\Ruta larga con espacios y Ñ\copia-de-macOS.sqlite"
$env:NEXORA_QA_BACKUP_OUTPUT = "$PWD\.tools\qa\intercambio-windows"
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --test accounting exchange_backup_between_platforms -- --ignored --exact --nocapture
```

Transfiere la copia que genera Windows a macOS. Ejecuta allí el mismo test con `NEXORA_QA_BACKUP_INPUT` apuntando a la copia recibida para comprobar la vuelta.

### Impresión física pendiente

Usa un informe ficticio de al menos tres páginas con totales, textos largos y números de página. En la aplicación instalada, imprime la página 2 en A4 vertical y vuelve a imprimir un intervalo en horizontal. Repite con A3 si la impresora admite ese papel. Compara el papel con el PDF guardado y registra modelo de impresora, sistema, tamaño, orientación, páginas y márgenes. Prueba cancelar y reintentar desde el diálogo nativo. Registra el resultado de una impresora virtual por separado.

## Automatización

Los workflows manuales incluyen Windows x64 y macOS Apple Silicon: versiones, pruebas de scripts, frontend, Rust, Clippy, paquetes y Playwright con accesibilidad. macOS ejecuta además las pruebas de producción en WebKit y el arranque del paquete con una base aislada. El workflow de Windows está configurado para instalar silenciosamente el NSIS en un runner nuevo, comprobar la DLL y el SQLite inicializado por WebView2, y guardar el registro y las mediciones de 1.000, 10.000 y 50.000 movimientos. La ejecución en el runner está pendiente. La entrega privada permanece en borrador. La promoción pública verifica criptografía y bytes remotos antes del manifiesto final; no reemplaza versiones ya publicadas.

## Evidencia de esta implementación

La matriz distingue las pruebas completadas de las ejecuciones parciales y pendientes.

El mínimo del ejecutable no acredita el mínimo de la interfaz. La [matriz oficial de Angular 22](https://angular.dev/reference/versions#browser-support) parte de Safari 17. [Apple distribuyó Safari 17.6 para Monterey](https://support.apple.com/en-us/120913), pero las primeras instalaciones de macOS 12 tenían un WebKit más antiguo. Hace falta probar el arranque, informes y exportación en WKWebView sobre Monterey para fijar el requisito de actualización exacto.

- **macOS 27.2 (26B123), Apple Silicon:** el archivo `Nexora_1.5.1_aarch64.dmg` se verificó con `hdiutil` (SHA-256 `03da93b6e9e34aa327ac6ccc2e450cde2fb806b6c10ac9edcaa3491c0a6be072`). `codesign --verify --deep --strict` verificó la firma ad hoc de la aplicación; el ejecutable Mach-O indica `minos 12.0`.
- **Paquete 1.5.2:** `Nexora_1.5.2_aarch64.dmg` pasó `hdiutil verify` (SHA-256 `22ad1973c9189f881e62b552f4d9a278cddd5435a38533543175ff1a40884a16`). Se revalidaron la firma ad hoc, la arquitectura arm64, `minos 12.0` y el arranque aislado.
- **Arranque nativo aislado (1.5.1):** la aplicación empaquetada creó un SQLite temporal con `integrity_check = ok`. En un segundo arranque con un libro ficticio de 450 €, se comprobó la vista previa PDF en WKWebView, su exportación por IPC a una ruta con espacios y `Ñ`, y la apertura y cancelación del diálogo de impresión PDFKit. No había impresora seleccionada y no se generó un trabajo físico.
- **Actualización manual en macOS 27.2:** con cuenta de usuario (UID 501), se abrió una copia de Nexora 1.3.2 para generar el esquema original. Se sembró un libro ficticio en sus siete tablas y se reemplazó la aplicación de prueba por la 1.5.2 extraída del DMG. En el arranque nativo se comprobó la igualdad exacta de todas las filas; `integrity_check` devolvió `ok` y `foreign_key_check` quedó vacío. Se usó un directorio personal temporal y se bloqueó el acceso a los datos reales. Registro local: `.tools/qa/final/macos-upgrade-1.3.2-to-1.5.2.log`. El flujo del actualizador firmado sigue pendiente.
- **Exportación nativa en 1.5.2:** la primera prueba detectó un fallo al cargar ExcelJS en el worker. Se corrigió la importación y se regeneraron ambos paquetes. En macOS 27.2 se guardaron PDF, CSV y XLSX en `Pruebas Ñ 1.5.2` con nombres que también contenían espacios y `Ñ`. Se abrió el PDF de una página, se comprobó el nombre del negocio en CSV y se leyeron las tres hojas del XLSX.
- **WebKit en navegador:** 2 pruebas de producción con política CSP correctas, incluida generación de PDF y exportación binaria de XLSX con 510 movimientos desde el worker. Este resultado complementa el arranque nativo; no acredita Monterey.
- **Pendientes externos:** Windows 11 x64, macOS 12 Apple Silicon, primera apertura de un paquete descargado, actualización con paquete firmado desde el canal de distribución, prueba ida/vuelta entre equipos y prueba física. La restauración entre destinos distintos sí está cubierta en Rust.

En macOS 27.2 arm64 se generó `Nexora_1.5.2_x64-setup.exe` con la corrección de Excel, usando cargo-xwin, LLVM, el SDK de Windows y NSIS. Su SHA-256 es `abadb5331ae74c4e91e58fefd054517592577d4ef206bbb78c428028d0b6a1c4`. `7zz t` verificó el archivo completo. Al extraerlo se comprobó que incluye la aplicación y PDFium x64, y el instalador sin conexión de WebView2. La DLL coincidió byte a byte con el archivo verificado por el script de preparación. Queda pendiente ejecutar el instalador y las pruebas de aceptación en Windows 11 x64.
