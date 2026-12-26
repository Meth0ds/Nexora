# Informe de mejoras de Nexora

Fecha: 25 de diciembre de 2026. Código analizado: `main`, versión 1.7.7 (`dc4b244`).

## Estado a 26 de diciembre de 2026

El resto del documento describe el proyecto antes de estos cambios.

| N.º | Estado | Resultado |
|---|---|---|
| 1 | Hecho | `ci.yml` en cada cambio y `dependencias.yml` cada semana. Acciones fijadas por SHA. Falta verlos ejecutarse en GitHub |
| 2 | Hecho | Límite de 1 GB para las copias recientes, espacio ocupado en Ajustes y aviso de poco disco |
| 3 | Hecho | Angular 22.3, Vite 7.3.8 y `npm audit` sin avisos. `cargo audit` no encuentra vulnerabilidades, solo avisos de paquetes sin mantenimiento y uno de código no seguro (`glib`) |
| 4 | Hecho | Cada comprobante se guarda una vez. Las copias externas y manuales siguen completas |
| 5 | Hecho | `docs/architecture.md` al día |
| 6 | Hecho | Retirados `write_export`, `print_pdf` y `prepare_update` |
| 7 | Hecho | Prettier, `cargo fmt` y ESLint aplicados y comprobados en la CI |
| 8 | Parcial | Divididos `backups.rs`, `protection.rs` y el asistente de importación. `settings.component.html` sigue entero: su CSS depende de la estructura exacta |
| 9 | Hecho en la frontera | Códigos en un `enum` único. Los errores siguen viajando como texto por el interior, y una prueba detecta los códigos inexistentes |
| 10 | Parcial | La aplicación ocupa 12 MB en lugar de 16. La carga inicial no cambia (1,20 MB) y ExcelJS se mantiene |

Tiempo de guardar un movimiento, con una prueba equivalente en el mismo equipo:

| Movimientos | Adjuntos | Antes | Ahora | 6 copias antes | 6 copias ahora |
|---|---|---|---|---|---|
| 1.000 | 0 | 39 ms | 28 ms | 2 MiB | 2 MiB |
| 20.000 | 0 | 201 ms | 161 ms | 23 MiB | 23 MiB |
| 1.000 | 50 MiB | 705 ms | 28 ms | 303 MiB | 52 MiB |
| 1.000 | 200 MiB | 1.259 ms | 29 ms | 1.205 MiB | 202 MiB |
| 1.000, cifrado | 200 MiB | Sin medir | 62 ms | Sin medir | 202 MiB |

## Resumen

Nexora está en buen estado. Los importes se calculan en céntimos enteros con control de desbordamiento, las escrituras son transaccionales y las copias se verifican antes de darse por válidas. El cifrado usa Argon2id, XChaCha20-Poly1305 y SQLCipher. No he encontrado errores contables ni vulnerabilidades graves en lo revisado.

El problema principal es de escala: **cada cambio guardado copia el libro entero, con todos sus comprobantes**. Con 200 MiB de adjuntos, guardar un movimiento tarda más de un segundo y las copias locales pueden llegar a unos 6 GB.

Las tres acciones con mejor relación entre beneficio y esfuerzo son:

1. Ejecutar las comprobaciones automáticamente en cada cambio.
2. Actualizar las dependencias con avisos de seguridad.
3. Limitar el espacio de las copias locales y avisar cuando falte disco.

## Prioridades

Puntuación: (impacto + riesgo) × (6 − esfuerzo), con cada factor de 1 a 5. Es una valoración orientativa.

| N.º | Mejora | Impacto | Riesgo | Esfuerzo | Puntos |
|---|---|---|---|---|---|
| 1 | Comprobaciones automáticas en cada cambio | 4 | 4 | 1 | 40 |
| 2 | Límite de espacio para las copias locales | 4 | 5 | 2 | 36 |
| 3 | Actualizar dependencias | 2 | 3 | 1 | 25 |
| 4 | Sacar los adjuntos de la copia por cambio | 5 | 4 | 4 | 18 |
| 5 | Actualizar la documentación de arquitectura | 2 | 2 | 1 | 20 |
| 6 | Retirar comandos sin uso | 1 | 2 | 1 | 15 |
| 7 | Formato automático y análisis estático | 2 | 2 | 2 | 16 |
| 8 | Dividir los archivos más grandes | 3 | 2 | 3 | 15 |
| 9 | Errores con tipo propio en Rust | 2 | 3 | 3 | 15 |
| 10 | Reducir el peso del frontend | 2 | 1 | 3 | 9 |

El orden recomendado está en el plan final. El punto 4 va antes de lo que indica su puntuación porque resuelve la causa del punto 2.

## Hallazgos

### 1. Las comprobaciones solo se ejecutan a mano

Los tres flujos de `.github/workflows` usan únicamente `workflow_dispatch`. Un error puede llegar a `main` sin que se ejecute ninguna prueba. El flujo de publicación sí las ejecuta, pero en ese momento corregir cuesta más.

**Propuesta:** añadir un flujo ligero para `push` y `pull_request` con comprobación de tipos, Vitest, pruebas de Rust sin escritorio y Clippy con todos los objetivos y la parte de escritorio. Sin ella, Clippy avisa de código sin uso que en realidad sí se utiliza, y `-D warnings` haría fallar el flujo. La matriz completa puede seguir siendo manual o nocturna. Conviene también fijar por SHA las acciones de `checks.yml`, como ya hace `release.yml`.

### 2 y 4. Cada cambio copia el libro completo

`mutate` llama a `protect_current_revision` después de cada escritura (`src-tauri/src/store/writes.rs`). Esa función genera una copia completa, la verifica y calcula su hash (`src-tauri/src/store/durability.rs`). Los comprobantes, de hasta 10 MiB cada uno, están dentro de la misma base de datos (`src-tauri/migrations/0008_workflow_content.sql`). El guardado no termina hasta que acaba la copia.

Tiempo de guardar un movimiento, sin cifrado. Mediana de 5 escrituras en compilación optimizada, en este Mac:

| Movimientos | Adjuntos | Mediana | Tamaño de 6 copias |
|---|---|---|---|
| 1.000 | 0 | 39 ms | 2 MiB |
| 20.000 | 0 | 201 ms | 23 MiB |
| 1.000 | 50 MiB | 705 ms | 303 MiB |
| 1.000 | 200 MiB | 1.259 ms | 1.205 MiB |

Se conservan 30 copias recientes y una diaria de los últimos 7 días, sin límite de tamaño. Con 200 MiB de adjuntos son unos 6 GB. No hay comprobación de espacio libre para estas copias: solo existe para las actualizaciones. Si el disco se llena y tampoco hay otra copia válida, Nexora bloquea nuevas escrituras. Es una decisión segura, pero el usuario se encuentra el libro parado.

No he medido libros cifrados ni equipos Windows.

**Propuesta a corto plazo:** limitar las copias también por tamaño total, conservando siempre la última y las diarias. Mostrar en Ajustes cuánto ocupan y avisar antes de que falte espacio.

**Propuesta de fondo:** guardar cada adjunto una sola vez, identificado por su hash (ya se calcula) y cifrado cuando el libro lo esté. La copia por cambio incluiría solo los datos contables y las referencias. Las copias manuales y externas seguirían siendo completas. Afecta a la restauración, a la migración y a Rescate, así que necesita diseño y pruebas propias.

### 3. Dependencias con avisos de seguridad

`npm audit` indica 7 avisos: 2 críticos, 2 altos y 3 moderados. El riesgo real es menor de lo que sugieren los números:

- Los 2 críticos corresponden a Vite y a `@angular/build`, que lo incluye. Afectan a servidores de desarrollo expuestos a la red, y el de Nexora escucha en `127.0.0.1`.
- En dependencias de producción queda 1 alto, `parse5`, que llega a través de `@angular/cdk`.

**Propuesta:** actualizar Angular de 22.2 a 22.3 y Vite a 7.3.8 o posterior, y repetir la auditoría. Añadir `cargo audit` a la CI: no está instalado en este equipo y las dependencias de Rust no se han auditado.

### 5. La documentación de arquitectura está desfasada

`docs/architecture.md` afirma que no hay autenticación ni servicios remotos, que `history` devuelve hasta 1.000 eventos y que solo la densidad se guarda en `localStorage`. Hoy hay contraseña, actualizador, páginas de 50 eventos y más preferencias guardadas. Es el documento que leerá primero quien se incorpore al proyecto.

### 6. Comandos sin uso

La interfaz no llama a `write_export`, `print_pdf` ni `prepare_update`. Los dos primeros tienen sustitutos binarios. Retirarlos reduce la superficie accesible desde la ventana web. Antes conviene confirmar que ninguna herramienta externa los usa.

### 7. Formato sin automatizar

Prettier marca 123 archivos de `src` y `cargo fmt` señala 207 bloques. No hay configuración de ESLint. Conviene aplicar el formato en un único commit aislado y comprobarlo después en la CI.

### 8. Archivos demasiado grandes

- `src/settings.component.html`: 1.503 líneas. Se puede dividir por secciones.
- `src-tauri/src/store/backups.rs`: 1.556 líneas. Mezcla copia, restauración y recuperación de arranque.
- `src-tauri/src/desktop/protection.rs`: 1.344 líneas.
- `src/import-wizard.component.ts`: 894 líneas.

Hay 64 componentes y solo uno con prueba unitaria propia. Las 26 entradas de `tests/e2e` compensan parte, pero son más lentas y detectan los fallos más tarde.

### 9. Errores identificados por texto

El código de error viaja como prefijo de un mensaje (`NEXORA_CONFLICT:…`) y se interpreta en `src-tauri/src/lib.rs`. Un prefijo mal escrito compila y termina como error genérico. Un `enum` de errores permitiría que el compilador lo detectara. Se puede migrar por módulos.

### 10. Peso del frontend

La carga inicial es de 1,19 MB y supera en 191 kB el aviso de 1 MB, aunque no llega al límite de 1,5 MB. ExcelJS y el motor de PDF aparecen en varios fragmentos diferidos, de 0,9 y 1,3 MB cada uno. Al ser una aplicación local, el efecto es pequeño. Rust ya sabe escribir XLSX por bloques, por lo que se podría estudiar retirar ExcelJS.

## Plan propuesto

| Fase | Contenido |
|---|---|
| 1. Inmediata | Puntos 1, 3, 5 y 6 |
| 2. Próxima versión | Punto 2 y formato automático (7) |
| 3. Con diseño previo | Punto 4 |
| 4. Continua | Puntos 8, 9 y 10, al tocar cada zona |

## Qué se ha comprobado

| Comprobación | Versión | Resultado |
|---|---|---|
| Vitest | 1.7.7 | 205 superadas |
| Pruebas de scripts | 1.7.7 | 18 superadas |
| Compilación de producción | 1.7.7 | Correcta, con aviso de tamaño |
| Pruebas de Rust sin escritorio | 1.7.7 | 154 superadas, 8 omitidas |
| Clippy con escritorio y `-D warnings` | 1.7.7 | Sin avisos |

**Sin comprobar:** pruebas de extremo a extremo, pruebas de Rust con escritorio, Windows y dependencias de Rust. La lectura del código fue selectiva y se centró en almacenamiento, copias, cifrado, comandos y servicios principales. El sistema comercial de licencias no está en `main` y queda fuera de este informe.
