# Nexora Rescate

Aplicación independiente para extraer una copia de seguridad cuando Nexora no abre.
Funciona sin iniciar la aplicación principal, sin servidor, sin Python y sin conexión.
En Windows x64 requiere WebView2, el mismo componente que usa Nexora. En macOS con
Apple Silicon usa WebKit del sistema.

## Uso

1. Cierra Nexora. Selecciona una de las copias detectadas o usa **Abrir archivo de copia** para localizar un archivo externo.
2. Pulsa **Comprobar copia**. En SQLite revisa la integridad, las relaciones y la estructura básica de Nexora. Para un archivo cifrado solo comprueba la estructura de la cabecera. La validación del contenido requiere desbloquear la copia en Nexora.
3. Pulsa **Guardar copia en…** y elige una ubicación privada, preferiblemente en otra unidad. Rescate crea un directorio nuevo, compara las huellas SHA-256 y vuelve a comprobar el archivo guardado.
   Si la copia es reciente, Rescate guarda también sus comprobantes en la carpeta `adjuntos`. Mantén esa carpeta junto a la copia.
4. Abre esa carpeta y conserva el original. En Nexora, usa **Libros → Importar copia → Importar como libro nuevo**. Revisa los últimos movimientos antes de seguir trabajando.

Rescate no sustituye el libro activo ni repara bases dañadas. Si se detectan archivos de trabajo de SQLite, conserva juntos el libro y sus archivos auxiliares. No los borres. Usa otra copia terminada.

## Desarrollo

El proyecto Tauri tiene su propio identificador, binario y bloqueo de dependencias. El código Angular comparte la cabecera, los estilos, las fuentes y los iconos con Nexora en tiempo de compilación. El paquete contiene su propia interfaz y no utiliza los servicios del libro ni el actualizador de Nexora.

Desde la raíz, instala las dependencias con `npm ci`. Con Rust, Tauri y los navegadores de Playwright disponibles, ejecuta `npm run test:rescue`. Para probar un libro sintético adicional, define `NEXORA_TEST_COPY` con la ruta absoluta de una copia sin cifrar, con movimientos y sin diarios pendientes. Las pruebas del navegador simulan la comunicación nativa. Las pruebas de Rust usan archivos temporales.

## Empaquetado local

Genera primero la interfaz desde la raíz con `npm run build:rescue`. En macOS, ejecuta `../node_modules/.bin/tauri build --bundles app --ci` desde la carpeta `rescue`. Para el ejecutable portátil de Windows, ejecuta `cargo build --manifest-path rescue/Cargo.toml --release --locked` desde la raíz en Windows x64 con MSVC. Repite el empaquetado después de modificar la interfaz.
