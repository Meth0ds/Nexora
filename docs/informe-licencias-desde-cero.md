# Nexora · Licencias desde cero

17 de diciembre de 2026 · Diseño para Windows x64 y macOS Apple Silicon · Base 1.7.1 · 90df45e

**Decisión recomendada.** Usar un panel privado en Cloudflare Workers con Access y un servicio independiente de licencias. Cada instalación autorizada demuestra que conserva una clave propia. El servidor decide qué equipos ocupan plaza y emite permisos temporales firmados que Nexora puede verificar sin conexión.

## Qué compra el cliente

Una licencia da derecho a editar en un máximo de X equipos registrados. Puede abrir varios libros en el mismo equipo sin consumir plazas adicionales. Cerrar la aplicación no libera la plaza. Si cambia de ordenador, el titular puede trasladarla de forma controlada.

## Qué controla el propietario de Nexora

Desde el panel podrá emitir una licencia, asignar equipos concretos, ampliar o reducir el cupo, renovar la vigencia, suspender y revocar. Cada cambio mostrará quién lo hizo, cuándo, con qué motivo y hasta qué momento puede seguir funcionando un dispositivo desconectado.

## Qué queda protegido

El control de licencias se aplicará a la edición en las nuevas versiones comerciales. Leer, hacer copias y exportar los datos propios seguirá siendo posible con las credenciales del libro. Ninguna clave de licencia servirá para descifrar contabilidad.

> El objetivo es impedir activaciones no autorizadas en el servicio oficial y dificultar que se copie un permiso entre equipos. Una aplicación que funciona sin conexión en un ordenador controlado por el usuario nunca ofrece una garantía absoluta contra la modificación local.

Las cifras de plazos, límites y capacidad de este informe son propuestas de producto. La rama de pruebas ya incluye un panel y una autoridad local. La versión distribuida sigue sin cambios. Las páginas 16 y 17 detallan la depuración y los criterios de calidad previos al lanzamiento.

---

# Punto de partida y alcance

He revisado el árbol local de Nexora, la separación entre la compilación estable y el piloto, la documentación del servicio anterior y las capacidades disponibles de Sites. El análisis es de arquitectura. No certifica el estado de ningún despliegue existente.

## Hallazgos que condicionan el diseño

| Evidencia local | Consecuencia |
| --- | --- |
| src-tauri/Cargo.toml, líneas 13–16 | La compilación normal usa desktop. Las funciones de licencia piloto requieren opciones adicionales. |
| src-tauri/src/desktop/mod.rs, líneas 185 y 210–225 | La opción del piloto cambia el registro del actualizador y el inicio de la supervisión. Son responsabilidades que conviene separar. |
| src-tauri/src/desktop/book.rs y src/licensing.service.ts | Existen puntos de integración en Rust y Angular. Habrá que inventariar todas las operaciones que modifican datos antes de aplicar restricciones. |
| docs/licencias.md y licensing/README.md | Existe un proyecto anterior de administración. Se tratará como un sistema independiente, fuera del nuevo producto. |

## Separación desde el primer día

Crear un Worker independiente, otra identidad de servicio, otra base de datos, claves nuevas por entorno y un protocolo propio con identificadores de producto y audiencia diferentes. No importar sesiones, códigos, decisiones, claves, tablas ni componentes del piloto. Conservarlo intacto hasta que el propietario decida su destino.

La aplicación estable seguirá teniendo su identificador, sus libros, su configuración de actualización y su formato de datos. El módulo comercial se integrará en una versión futura. No se reutilizará la firma de actualizaciones para emitir permisos.

## Límite comercial decisivo

Las versiones 1.7.0 y 1.7.1 ya distribuidas no pueden adquirir una obligación de activación retroactiva. El valor de pago debe estar en las mejoras futuras, soporte y servicios contratados. Hay que decidir por escrito qué derechos conservan los usuarios actuales antes de activar restricciones.

---

# Arquitectura y límites de confianza

La recomendación prioriza el control de las claves y la recuperación ante incidentes. El panel se alojará en licencias.uvh.es. La autoridad que concede derechos permanecerá en un servicio con almacenamiento transaccional y firma administrada.

## Recorrido de las operaciones

| Origen | Destino | Responsabilidad |
| --- | --- | --- |
| Operador | Cloudflare Access | Inicio de sesión, búsquedas, revisión de cambios y confirmaciones. |
| Worker del panel | API administrativa por HTTPS | Traslada la identidad verificada, la operación exacta y una autorización de servicio de alcance limitado. |
| Nexora en Rust | API pública de dispositivos | Registro, activación, consulta, renovación y devolución de plaza. Sin rutas administrativas. |
| Ambas API | Autoridad de licencias | Aplica la misma política, serializa los cambios por licencia y registra su resultado. |
| Autoridad | PostgreSQL y firmante KMS | Guarda el estado, autoriza la firma y conserva evidencia de cada emisión. |
| Procesador de eventos | Archivo de auditoría independiente | Copia cambios confirmados, genera alertas y permite reconstruir decisiones. |

## Por qué esta división

El Worker privado usará control-licencias.uvh.es con una identidad de servicio. El escritorio accederá a api-licencias.uvh.es mediante la clave del equipo. Las dos rutas previstas en el túnel terminan en puertos separados. Los dispositivos no reciben credenciales de administración.

Un único servicio modular con dos puertas de entrada es suficiente al principio. La base central será la única fuente de plazas. D1 podría guardar preferencias de visualización del panel. Se evitará duplicar el registro de licencias en D1 y PostgreSQL.

## Alternativa de menor coste

Un segundo servicio para dispositivos con Worker y D1 requeriría validar por separado acceso entre servicios, límites, atomicidad, recuperación y conectividad al firmante. Solo lo adoptaría tras un prototipo que supere los mismos ensayos concurrentes. La propuesta principal implica contratar infraestructura externa.

---

# HardwareID y privacidad

La identidad se construirá a partir de una clave de dispositivo generada localmente. Su identificador público será una referencia aleatoria del servidor. La huella de la clave pública permitirá reconocer la misma instalación dentro del producto.

## Protección por plataforma

| Equipo | Diseño propuesto | Evidencia aceptable |
| --- | --- | --- |
| Windows con TPM compatible | Crear una clave de firma P-256 mediante CNG y el proveedor de plataforma de Microsoft. Aplicar permisos al usuario o servicio autorizado. | Solo marcar «hardware verificado» si una cadena de atestación válida vincula esa clave al desafío y a una raíz admitida. |
| Mac con Apple Silicon | Crear la clave P-256 con Secure Enclave y conservar su referencia mediante el Llavero. Mantener la identidad de firma entre actualizaciones. | Probar continuidad en la distribución real. Hasta validar una atestación aplicable a esa aplicación, mostrar «protección local declarada». |
| Equipo incompatible | Perfil opcional con clave protegida por el sistema, aprobación manual y permiso más corto. | Mostrar «protección por software». Una licencia estricta no aceptará este perfil automáticamente. |

## Qué significa un equipo

Al principio se contará una instalación por perfil del sistema operativo. Si dos empleados usan cuentas distintas en el mismo ordenador, podrían registrarse como dos instalaciones. Para vender plazas por máquina física compartida se necesitará un componente local común con permisos mínimos, gestión de usuarios y pruebas específicas. No prometer equivalencia física antes de resolverlo.

El panel enseñará un alias elegido por el usuario y una referencia corta, por ejemplo «Caja norte · EQ-8K3F». No recogerá MAC de red, IMEI, serial de disco, nombre de usuario ni números de placa. Un cambio de disco o memoria no debería exigir otra licencia si la clave sigue disponible.

> Una firma válida acredita posesión de una clave. Por sí sola no acredita el modelo de hardware, la integridad del ejecutable ni que la máquina sea física. Las máquinas virtuales necesitan una política explícita y pruebas de restauración.

Fuentes técnicas en la última sección, apartados 1 a 4.

---

# Reglas comerciales y estados

Separar el contrato, la autorización de un equipo y el permiso temporal evita que una incidencia de red se interprete como una revocación.

| Objeto | Estados principales | Regla |
| --- | --- | --- |
| Licencia | Borrador, activa, suspendida, revocada | La caducidad se calcula por fecha UTC. Revocar es definitivo. Suspender es reversible. |
| Equipo vinculado | Solicitado, reservado, activo, en retirada, retirado | Una solicitud pendiente no ocupa plaza. Reserva, activo y retirada sí cuentan hasta su liberación efectiva. |
| Invitación | Emitida, usada, anulada o caducada | Un uso para un solo equipo. La invitación no sirve para renovar indefinidamente. |
| Permiso firmado | Vigente, vencido o invalidado al consultar | Su vencimiento nunca supera el fin del contrato ni el límite sin conexión. |

## Parámetros recomendados para el lanzamiento

- **Contrato.** Admitir fecha de fin o derecho perpetuo. Si el derecho perpetuo exige validaciones periódicas, comunicarlo antes de la compra y definir qué sucede al cerrar el servicio.
- **Plazas.** Número entero positivo configurable por licencia. Iniciar con una plaza por defecto y permitir ampliaciones autorizadas. Editar el cupo no revoca equipos automáticamente.
- **Registro.** Aprobación manual por defecto. Activación automática solo mediante invitación individual y con cupo disponible. Las solicitudes sin resolver caducan a las 24 horas.
- **Permiso ordinario.** Hasta 72 horas sin conexión, con renovación cada 12 horas y dispersión aleatoria. Perfil estricto de 24 horas con renovación cada 4 horas.
- **Excepciones.** Hasta 7 días para clientes autorizados con conectividad irregular. Registrar el motivo y mostrar que la retirada remota puede tardar ese mismo tiempo.

## Ejemplo operativo

Una licencia con tres plazas tiene dos equipos activos y uno en retirada hasta mañana. El panel muestra «3 de 3 ocupadas · 1 pendiente de liberación». Solo podrá incorporarse una cuarta solicitud cuando una plaza quede libre o el operador apruebe una ampliación.

---

# Emisión y activación paso a paso

## 1. Crear el derecho

El operador selecciona la referencia de cliente, el producto, la vigencia, el cupo, la política de conexión y el modo de aprobación. Una vista previa resume el resultado. Al confirmar, el servidor valida sus atribuciones y registra el contrato. La referencia visible de licencia no es secreta.

## 2. Invitar al equipo

El panel genera una invitación individual aleatoria de 128 bits como mínimo y 24 horas de duración inicial. Se muestra una sola vez, agrupada para facilitar su copia y con comprobación de errores de escritura. El servicio conserva una huella autenticada. Si se pierde, se invalida y se genera otra. Evitar enlaces que contengan el código en la URL.

## 3. Identificar la solicitud

Nexora crea su clave local y solicita un desafío breve. La prueba vincula la operación, el producto, la clave pública, la referencia de invitación, la audiencia, un valor aleatorio y una caducidad de dos minutos. La autorización se procesa una sola vez y cada reintento conserva el mismo identificador de operación.

## 4. Aprobar y reservar

En modo manual, cliente y operador comparan una referencia de solicitud por un canal conocido. El operador selecciona la plaza y confirma el alias. El servicio vuelve a comprobar vigencia y capacidad dentro de la transacción. Si otro equipo tomó la última plaza, la solicitud queda pendiente sin conceder derechos adicionales.

## 5. Entregar el permiso

El firmante recibe exclusivamente una solicitud autorizada de formato cerrado. La aplicación verifica firma, producto, clave vinculada, fechas, versión del formato y derechos. Antes de habilitar edición comprueba que la clave local aún responde. Guarda el permiso fuera de la carpeta de los libros.

> Si el usuario cierra Nexora durante el registro, la siguiente apertura recupera la solicitud existente. Una interrupción tras confirmar no debe generar otra plaza ni obligar a emitir otra licencia.

---

# Renovación, revocación y continuidad

## Revocar una licencia completa

La ficha muestra los equipos afectados, el último contacto y el vencimiento máximo de los permisos emitidos. Se exige motivo, verificación reciente y confirmación de la referencia. La autoridad bloquea nuevas emisiones, cancela solicitudes abiertas e incrementa la revisión de la licencia. Se registra un evento permanente.

Con conexión, la aplicación comprueba el estado al abrir, al recuperar conectividad y cada 15 minutos mientras está activa, con variación aleatoria. Una respuesta de retirada autenticada se conserva localmente. Sin conexión, un permiso válido puede seguir funcionando hasta su vencimiento. El panel mostrará «orden registrada», «recibida» o «sin confirmar» por separado.

## Trasladar una plaza

- **Equipo disponible.** Iniciar devolución desde Nexora, autenticar la solicitud y confirmar en el servidor. Retirar el permiso local. En política estricta mantener la plaza hasta el vencimiento del último permiso emitido si se exige evitar solapamientos incluso con copias restauradas.
- **Equipo averiado o perdido.** El operador revisa la titularidad, bloquea futuras renovaciones y programa la liberación. Una plaza temporal extra requiere autorización explícita, fecha de fin y registro de la posible coincidencia.
- **Reducción de cupo.** Seleccionar explícitamente qué equipos retirar y revisar el cupo resultante. Si quedan permisos vivos por encima del cupo nuevo, programar la reducción y mostrar la fecha efectiva. No elegir equipos por antigüedad de forma silenciosa.

## Cuando falla la red o el reloj

Distinguir indisponibilidad de una denegación confirmada. Conservar el permiso válido, reintentar con espera progresiva y avisar con 24 y 4 horas de margen según perfil. Usar hora firmada del servidor y reloj monotónico durante la sesión. Ante una incoherencia importante pedir resincronización sin borrar datos ni declarar fraude.

Al agotarse el plazo, impedir nuevas operaciones de edición. Las transacciones ya aceptadas terminan o revierten de forma atómica. Conservar borradores locales recuperables y explicar cómo renovar. No cerrar la aplicación por sorpresa.


---

# Panel privado en Cloudflare

El panel debe responder en segundos a tres preguntas. ¿Qué licencia corresponde a este cliente? ¿Qué equipos pueden editar ahora? ¿Qué cambiará si confirmo la operación?

## Estructura de la interfaz

| Vista | Información prioritaria | Acción principal |
| --- | --- | --- |
| Resumen | Solicitudes pendientes, próximas caducidades, incidencias de renovación y salud de la firma | Resolver pendientes |
| Licencias | Cliente, referencia, estado, plaza ocupada y reservada, vencimiento y último contacto | Emitir licencia |
| Equipos | Alias, referencia, sistema, versión, evidencia de protección y permiso hasta | Revisar solicitud |
| Actividad | Actor, objeto, motivo, estado anterior y posterior, fecha y referencia del evento | Investigar cambio |
| Políticas | Duración sin conexión, aprobaciones, cupos y vigencia de cada versión de política | Simular impacto |
| Administración | Usuarios autorizados, roles, incidentes, estado de copias y revisiones | Revisar accesos |

## Composición visual

Barra lateral plegable, buscador global por referencia o alias, navegación por teclado y filtros persistentes por operador. El encabezado identifica siempre el entorno de producción o pruebas. En escritorio, una tabla conserva su posición y abre la ficha lateral. En móvil la ficha ocupa toda la pantalla y mantiene un botón claro de regreso.

La ficha da prioridad a cupo, fecha de próxima liberación y acciones pendientes. Las etiquetas combinan texto, icono y color. Las fechas incluyen zona horaria, con UTC en el detalle. «Último contacto» no significa que el equipo esté conectado ahora. Los informes usarán intervalos con hora de corte visible.

## Emisión guiada

Un asistente de tres pasos reúne cliente y producto, después equipos y condiciones, y finalmente revisión. El operador puede volver sin perder campos. Tras emitir se ofrece copiar la invitación, registrar su entrega y abrir la ficha. Para emitir más plazas se generan invitaciones separadas. Un error de red deja disponible «Comprobar resultado».

---

# Ficha de licencia y supervisión

Ejemplo ficticio de una ficha de producción. Los nombres, referencias y horas siguientes son ilustrativos.

## Taller Norte · NX-42Q8

Activa · Profesional · Vigencia hasta el 31 de diciembre de 2027 · Política ordinaria · 3 de 3 plazas ocupadas.

| Equipo | Protección | Último contacto | Permiso hasta |
| --- | --- | --- | --- |
| Caja principal · 7F2A | TPM verificado | Hoy, 10.12 | 19 dic, 09.00 |
| Oficina · 3K9P | Secure Enclave declarado | Hoy, 09.37 | 19 dic, 08.00 |
| Portátil · 8D1M | En retirada | Ayer, 18.20 | 18 dic, 18.20 |

> Hay una solicitud de «Caja auxiliar». La próxima plaza se libera el 18 de diciembre a las 18.20. Puedes programar su revisión o ampliar el cupo. Todas las horas de esta ficha se muestran en Madrid.

## Acciones con contexto

- **Revisar equipo.** Mostrar clave abreviada, historial de vínculos, última renovación, versión de Nexora y estado de la evidencia. No presentar detalles técnicos irrelevantes al operador.
- **Cambiar plazas.** Mostrar «3 → 5» y dos plazas nuevas. Si el cambio es «3 → 2», abrir la selección de equipos y explicar la fecha efectiva.
- **Suspender.** Pedir motivo, duración opcional y confirmación. Mostrar qué renovaciones se bloquearán. Reanudar conserva el historial y exige revalidación.
- **Revocar.** Acción separada del menú habitual. Resumir equipos, contratos vinculados y fecha límite sin conexión. Una revocación errónea se corrige con un nuevo derecho enlazado al anterior.

## Experiencia dentro de Nexora

La vista de Angular Material separa la vigencia de la licencia, el tiempo sin conexión y las plazas ocupadas. Las acciones se adaptan al estado. La página 18 muestra la pantalla y los pasos para recuperar el acceso.

---

# Operadores y seguridad del panel

## Identidad y permisos

El Worker verifica el JWT de Cloudflare Access. Asociar la referencia estable del equipo de Access y del usuario a un operador previamente autorizado. Denegar identidades desconocidas. El primer acceso nunca concede privilegios por sí mismo. La rama exige además un código temporal de seis cifras de la aplicación de autenticación.

| Rol | Puede hacer | Requiere autorización superior |
| --- | --- | --- |
| Propietario | Definir políticas, delegar funciones, gestionar recuperación y revisar incidentes | Revisión independiente para cambios masivos si existe segundo responsable |
| Gestor | Emitir y renovar dentro de límites, aprobar equipos, ampliar cupos permitidos | Revocación definitiva y excepciones de cupo |
| Soporte | Consultar datos mínimos, proponer traslados, añadir motivos | Activar, conceder días extra y cambiar condiciones |
| Auditor | Consultar historial y exportar informes filtrados | Toda modificación |

El panel permite al propietario crear cuentas delegadas, cambiar roles y suspender accesos. Cada cambio exige motivo y llave. El alta OTP y el primer registro de llave se autorizan por separado. La restauración pausa los accesos delegados hasta su revisión. La invitación privada de cada operador en Access queda pendiente de verificación.

## Operaciones sensibles

La API administrativa validará identidad de servicio, operador, alcance, revisión actual del recurso y contenido de la acción. La autorización del navegador no basta. Aplicar protección de origen y contra peticiones cruzadas, respuestas privadas sin caché y límites por actor. Evitar credenciales persistentes accesibles desde JavaScript.

Para revocar, cambiar roles o ampliar límites globales, exigir una confirmación vinculada al resumen exacto del cambio. La rama incorpora WebAuthn con verificación de usuario para confirmar cambios. Antes de comprometer esta interfaz se debe probar el origen licencias.uvh.es, el contexto de navegación y la compatibilidad con llaves físicas. Si falla, utilizar una página de aprobación independiente bajo dominio propio.

## Recuperación administrativa

Si existe un único propietario, registrar dos autenticadores independientes y conservar uno como reserva. Para acciones masivas exigir revisión individual o una segunda persona cuando exista. Mantener un procedimiento de recuperación documentado, con demora y notificación. Revisar trimestralmente miembros, administradores de Cloudflare y permisos sobre despliegues.

La capacidad de modificar el Worker es un privilegio sensible. Separar, cuando sea viable, a quien despliega la interfaz de quien administra la autoridad de firma.

---

# Modelo de datos e integridad

La autoridad mantendrá identificadores aleatorios, fechas UTC y revisiones crecientes. Los datos comerciales detallados pueden residir en el sistema de ventas. El panel solo necesita una referencia de cliente y un alias autorizado.

| Entidad propuesta | Contenido mínimo |
| --- | --- |
| customers, licenses | Referencia externa, producto, estado, inicio, fin, límite vigente y futuro, política, revisión y generación de revocación. |
| policies, entitlements | Reglas versionadas, duración máxima, capacidades contratadas y exigencia de aprobación. |
| devices, bindings | Clave pública, alias, evidencia, licencia, generación del vínculo, último contacto y fin de reserva. |
| invitations, requests | Huella autenticada, plazo, solicitante, estado y resultado de aprobación. |
| grants, operations | Identificador único, datos exactos por firmar, vencimiento, versión de clave, idempotencia y resultado. |
| operators, approvals | Identidad de Access, rol, alcance, límites, autorización reciente y operación aprobada. |
| audit_events, outbox | Actor, causa, revisión, cambios mínimos, referencia de correlación y entrega al archivo. |

## Garantía de plazas

Una transacción bloquea la licencia correspondiente, comprueba su revisión, vigencia y cupo, consume la invitación, reserva la plaza e inserta el evento. Una restricción de unicidad impide duplicar un vínculo vigente. Los reintentos con la misma operación recuperan el resultado original. Un mismo identificador con datos diferentes debe rechazarse.

La firma externa ocurre después de reservar. Antes de entregar el permiso, otra transacción comprueba que la licencia y la generación del vínculo siguen autorizadas. Si se revocó mientras firmaba, descartar el resultado y registrar el hecho. Mantener las reservas de resultado incierto hasta conciliar el estado.

## Contrato de interfaces

Separar consultas de comandos. El escritorio solicita desafío, alta, estado, renovación y devolución. El panel consulta licencias, decide solicitudes y cambia condiciones. Cada respuesta incluye referencia de operación, revisión y hora del servidor. Los conflictos obligan a actualizar la ficha. Los errores públicos deben evitar revelar si una referencia pertenece a otro cliente.

---

# Firma, claves y distribución

## Cadena de confianza propuesta

Una raíz de licencias mantenida fuera de línea autoriza un conjunto versionado de claves operativas. La aplicación incorpora la parte pública de la raíz. El servicio firma permisos con una clave asimétrica administrada por KMS o HSM, separada por producto y entorno. El panel no recibe material privado de firma.

Como opción inicial, evaluar ECDSA P-256 con SHA-256 por su disponibilidad en dispositivos y servicios administrados. Elegir un formato firmado estándar, por ejemplo JWS con ES256, y una biblioteca mantenida en cada lenguaje. Verificar compatibilidad de formatos de firma entre KMS y Rust con vectores conocidos.

## Campos obligatorios del permiso

| Grupo | Datos que quedan cubiertos por la firma |
| --- | --- |
| Propósito | Versión del formato, emisor, audiencia, producto y entorno |
| Identidad | Licencia, vínculo, generación, huella de clave del equipo e identificador del permiso |
| Derechos | Capacidades autorizadas, política y revisión |
| Tiempo | Emisión, inicio, vencimiento y siguiente comprobación recomendada |

Validar el algoritmo permitido, el identificador de clave y el propósito antes de conceder derechos. Una clave indicada por un permiso debe figurar en la lista de confianza. Rechazar formatos desconocidos y valores ambiguos. Las respuestas de estado deben quedar vinculadas a la consulta actual y al permiso concreto.

## Rotación y contingencia

Introducir la nueva clave pública antes de emitir con ella. Conservar la anterior durante la vigencia máxima de permisos aceptables y retirar su capacidad de firma al completar el cambio. Ante compromiso, suspender la emisión afectada, publicar una revisión de confianza, renovar con una clave limpia y contabilizar los equipos todavía desconectados.

## Distribución de Nexora

Mantener tres responsabilidades separadas. La firma de permisos pertenece al servicio comercial, la firma Tauri al actualizador y las identidades de plataforma a la distribución de ejecutables. Antes del lanzamiento comercial, presupuestar Authenticode en Windows y Developer ID con notarización en macOS. Confirmar que la continuidad de las claves locales sobrevive a una actualización real.

---

# Protección de los libros y privacidad

## Política de operaciones en Rust

| Operación | Permiso vigente | Sin permiso de edición |
| --- | --- | --- |
| Abrir, consultar, imprimir y exportar datos propios | Permitida | Permitida con las credenciales normales del libro |
| Crear copia de seguridad y recuperar acceso a los datos | Permitida | Permitida en flujo de recuperación seguro |
| Crear movimientos, importar o modificar categorías | Según derechos | Bloqueada antes de iniciar la mutación |
| Restaurar sobre un libro existente | Confirmación y copia previa | Recuperación en destino separado, sin sobrescribir el original |
| Actualizar Nexora, activar o contactar con soporte | Permitida | Permitida |

La interfaz reflejará el estado recibido desde Rust. La capa de negocio volverá a autorizar cada operación, incluidos procesos en segundo plano, importaciones y acciones por lotes. Definir explícitamente qué escrituras técnicas de mantenimiento o migración pueden ocurrir durante una consulta. Si la apertura exige transformar el formato, conservar copia previa y ofrecer una salida segura.

## Datos que salen del ordenador

Solo identificador aleatorio, clave pública, alias opcional, plataforma, versión, evidencia estrictamente necesaria y tiempos de validación. Evitar rutas, nombres de libros, saldos, movimientos, adjuntos y credenciales. Mantener diagnósticos de soporte separados y revisables por el cliente.

La seudonimización no garantiza anonimato. Documentar finalidad, base jurídica, proveedores, transferencias, derechos y plazos antes del lanzamiento. Como punto de partida, borrar solicitudes fallidas a los 7 días, conservar diagnósticos operativos 30 días y revisar tras 12 meses el historial administrativo. Ajustar según obligaciones aplicables y contratos. Revisar también registros de proveedores y copias de seguridad.

## Fin del servicio

Prever una salida para clientes con derechos perpetuos. Una opción es entregar permisos finales vinculados a equipos concretos o una versión de continuidad bajo condiciones definidas. Explicar por contrato los límites del traslado posterior. Conservar siempre la opción de exportar y hacer copias sin depender de un servidor comercial.


---

# Operación, capacidad y coste

## Supervisión útil

El panel debe distinguir un problema comercial de una incidencia técnica. Mostrar solicitudes por revisar, ocupación, permisos próximos a vencer, renovaciones fallidas por plataforma, tiempo de respuesta del firmante, antigüedad de la última copia y eventos pendientes de archivar. Añadir filtros por periodo, versión y causa. Los informes nunca incluirán invitaciones completas.

Como umbrales iniciales, avisar si fallan más del 5 % de renovaciones durante diez minutos con al menos 20 intentos, si la cola de firma supera dos minutos o si falta una copia programada. Correlacionar por versión y plataforma antes de suspender derechos. Las alertas generan revisión humana, sin sanciones automáticas.

## Estimación de tráfico

Supuesto superior simplificado de equipos activos 24 horas, consulta cada 15 minutos y dos renovaciones diarias. Las renovaciones se cuentan por separado. Faltan aperturas, reintentos, operaciones del panel y tráfico de incorporación.

| Equipos | Consultas por día | Renovaciones por día | Renovaciones en 30 días |
| --- | --- | --- | --- |
| 100 | 9.600 | 200 | 6.000 |
| 1.000 | 96.000 | 2.000 | 60.000 |
| 10.000 | 960.000 | 20.000 | 600.000 |

Si cada consulta de estado también exige una firma administrada, 1.000 equipos pueden consumir 2.940.000 firmas en 30 días antes de reintentos. Medir este coste en el prototipo. Agrupar renovación y estado cuando coincidan. Evitar escribir una fila de historial con cada consulta correcta.

## Presupuesto y recuperación

El coste mensual se calculará sumando alojamiento, base de datos, copias, peticiones, operaciones de firma, observabilidad y soporte. Añadir por separado certificados, dominio, revisión externa y tiempo de desarrollo. Sin proveedor, región, volumen y cuotas verificadas, no sería fiable dar una cifra en euros.

Objetivos propuestos para el servicio comercial, sujetos a ensayo, de recuperación en cuatro horas y pérdida máxima de cinco minutos de registros. Ante una restauración, congelar emisiones hasta reconciliar revocaciones, permisos vivos y reservas con el archivo independiente. Ensayar recuperación trimestralmente.

---

# Pruebas que autorizan el lanzamiento

| Escenario | Resultado verificable |
| --- | --- |
| Dos equipos solicitan la última plaza a la vez | Solo uno obtiene un permiso. La ocupación final coincide con el historial. |
| Se repite una activación por pérdida de red | Misma operación y mismo vínculo, sin duplicados. |
| Se usa una copia del permiso en otro perfil | La edición exige la clave vinculada. Leer el libro conserva sus controles normales. |
| Se revoca durante la emisión | El permiso pendiente no se entrega tras el cambio de generación. |
| Se reduce el límite de cinco equipos a dos | El propietario selecciona los equipos que retira. La fecha efectiva respeta los permisos pendientes. |
| El servidor está caído o el reloj cambia | No se borran datos. Se explica el estado y se conserva la edición durante la vigencia comprobable. |
| Caduca durante una importación | Transacción completa o revertida, sin datos parciales. Se conserva el material de origen. |
| Se actualiza o reinstala Nexora | La actualización conserva la identidad. Si se perdió la clave, se ofrece traslado controlado. |
| Cambia el rol de un operador | La siguiente operación privilegiada se vuelve a autorizar y queda registrada. |
| Cambia la clave de firma o se recupera la base | La rotación conserva permisos legítimos. La restauración no reactiva derechos retirados. |

## Matriz mínima de laboratorio

Windows 10 y 11 con TPM disponible y con alternativa autorizada, instalación limpia sin WebView2, Mac Apple Silicon con aplicación distribuida y firmada, perfiles compartidos, suspensión, red intermitente y sustitución del equipo. Verificar de forma específica el cierre tras «Actualizar al salir» y la conservación de la identidad en las dos plataformas.

Repetir la migración de libros de 1.6.4 y 1.7.1, normales y cifrados, con adjuntos y copias. Comparar contenido antes y después, comprobar recuperación y confirmar que no se transmiten datos contables. Estas son pruebas futuras del sistema propuesto.

---

# Depuración de errores

**Prioridad de lanzamiento.** Cada fase incluye tiempo para reproducir fallos, corregir su causa y comprobar que la solución no rompe los demás recorridos. Un defecto que pueda alterar un libro, conceder acceso indebido o dejar al titular sin recuperación detiene la publicación.

## Incidencias corregidas en la rama comercial

| Caso y reproducción | Resultado exigido tras la corrección |
| --- | --- |
| 01 · Al emitir, dejar la fecha vacía producía una licencia perpetua sin una decisión expresa. | El formulario exige una fecha o una elección explícita del propietario. El servicio rechaza la emisión y la renovación perpetuas de un gestor. |
| 02 · Con más de cien eventos, los más antiguos quedaban fuera de la ficha. | El filtro recorre 131 eventos directos en seis páginas sin perder ni repetir ninguno. Excluye la actividad de otro equipo. |
| 03 · Tras el alta inicial, pulsar de nuevo «Registrar llave» llevaba a una autorización ya consumida. | «Mis llaves» ofrece un alta de reserva autorizada con la primera llave. La segunda permite retirar la primera y seguir trabajando. |
| 04 · Al cerrar la ficha de llaves y abrir «Accesos», la confirmación anterior seguía en el contenido oculto. | Cerrar limpia el estado del diálogo. El historial conserva la entrada de auditoría correspondiente. |

## Plazas disponibles durante una reducción

Con cinco plazas contratadas, tres ocupadas y un nuevo límite de dos, el contador anterior indicaba dos plazas disponibles. Ahora muestra cero. La prueba compara el vencimiento de la reserva en PostgreSQL con el historial de la operación y la respuesta firmada para Nexora. La consulta se realiza después de confirmar el cambio.

## Cómo se verifica una corrección

1. Registrar versión, sistema operativo, rol, estado inicial, pasos mínimos, resultado observado y resultado esperado. Trabajar con datos sintéticos. Excluir códigos, cookies, claves, imágenes QR y contenido contable de capturas y registros.

2. Reproducir el fallo, aislar la capa responsable y añadir una prueba que detecte la regresión. Tras aplicar el cambio, repetir el recorrido normal, la cancelación y el reintento. Comparar permisos, plazas e historial antes y después.

3. Adjuntar la evidencia al cambio. Si la corrección afecta a identidad o datos, repetir también la recuperación y la actualización desde la última versión admitida. Reabrir el caso ante cualquier diferencia sin explicar.

> Evidencia local · 18 pruebas de autoridad, panel y restauración, 2 de integración nativa con PostgreSQL y 10 de licencia en WebKit superadas. Chromium utiliza dos autenticadores virtuales.

---

# Acabado y criterio de publicación

**El sistema debe estar muy pulido antes de salir a producción.** Tanto el panel como Nexora deben permitir que una persona termine cada tarea sin adivinar qué ha ocurrido, si ha guardado un cambio o cómo recuperarse de un error.

## Revisión de producto obligatoria

| Área | Qué debe poder comprobar quien revisa |
| --- | --- |
| Acceso y recuperación | El alta explica qué dispositivo usar. Un código caducado informa del siguiente paso. Cancelar una verificación no modifica el estado. Perder una llave permite usar la reserva. |
| Decisiones delicadas | Antes de confirmar se identifican cliente, equipo, efecto, reversibilidad y fecha efectiva. Una pulsación repetida no duplica el cambio. |
| Estados de pantalla | Revisar carga, primer uso, lista vacía, búsqueda sin resultados, error, sesión caducada y conexión recuperada. La interfaz nunca afirma que se guardó algo sin confirmación. |
| Lectura y accesibilidad | Probar teclado, foco visible, lector de pantalla, ampliación al 200 %, contraste y nombres largos. Ningún estado depende solo de un color. |
| Diseño adaptativo | Revisar móvil desde 320 px, portátil y monitor amplio. Evitar textos cortados, acciones ocultas, desplazamiento lateral accidental y diálogos imposibles de cerrar. |
| Continuidad del negocio | Ante caducidad o caída del servicio, explicar qué sigue disponible. Abrir, copiar y exportar libros propios conserva los controles originales. |

## Decisión de salida

**Bloquean la entrega** los defectos críticos o graves abiertos, cualquier pérdida de datos o de acceso legítimo, las acciones ambiguas con efectos irreversibles y los fallos que impidan completar una tarea principal. Los defectos menores requieren responsable, fecha y aceptación explícita antes de aplazarlos.

**Pendiente de validación externa.** El Worker ya está cargado sin rutas públicas. Access y el túnel aún no están activos. Hay que verificar el dominio definitivo, el acceso real con OTP, dos llaves físicas independientes, los equipos Windows y macOS y la recuperación con la infraestructura de producción. Las pruebas locales no acreditan estos puntos.

> Antes de publicar, registrar la versión candidata, los entornos probados, los resultados y la decisión de salida. Ensayar la reversión y comprobar que conserva los libros y las revocaciones.

---

# La licencia dentro de Nexora

**Ajustes → Licencia.** La primera línea responde a la pregunta más importante al abrir el libro. ¿Puedo editar en este equipo? La pantalla identifica el estado con texto e icono y presenta las acciones disponibles para ese caso.

![Vista de la licencia activa en Ajustes de Nexora](licencia-nexora.png)

**Captura de la aplicación en WebKit con datos simulados.** La licencia del ejemplo no caduca. El permiso para trabajar sin conexión sí vence. La fecha y el tiempo restante indican cuándo toca volver a conectarse. El contador de plazas refleja la última consulta al servicio.

## Qué hacer si cambia el acceso

- **En espera.** Comprobar la aprobación o sustituir el código. Cancelar el cambio limpia el campo y mantiene la solicitud pendiente.
- **Suspensión temporal.** Conservar el acceso de consulta. Cuando el administrador reanude la licencia, actualizar la autorización. Una revocación definitiva requiere otra invitación.
- **Ayuda.** Desplegar «Datos para soporte» y copiar la referencia de equipo o licencia. Nunca enviar el código de activación, un código OTP ni archivos contables.

> El diseño se adapta al ancho del panel de Ajustes. En una ventana estrecha los datos se apilan y las acciones ocupan todo el ancho. La comprobación de accesibilidad debe incluir teclado, ampliación y lector de pantalla en las dos plataformas.

---

# Plan de ejecución por fases

Estimación inicial para un desarrollador con experiencia en Tauri, infraestructura y aplicaciones web. Son semanas de trabajo efectivo, sin plazos de terceros ni revisión legal. Cada fase incluye depuración y revisión del acabado. La salida requiere las evidencias de las secciones de depuración y calidad.

| Fase | Entrega y criterio de salida | Esfuerzo |
| --- | --- | --- |
| 0 · Producto | Condiciones para clientes antiguos, definición de equipo, plazos y plan de continuidad aprobados. | 0,5–1 semana |
| 1 · Viabilidad | Worker privado de prueba, identidad, autorización adicional, flujo HTTPS al servicio, KMS y claves reales en ambos sistemas. | 1–2 semanas |
| 2 · Autoridad | Modelo nuevo, emisión, reservas, renovación, revocación, eventos y pruebas de concurrencia. | 2–3 semanas |
| 3 · Panel | Resumen, buscador, ficha, asistente, equipos, políticas, roles e historial con datos ficticios y después integración. | 2–3 semanas |
| 4 · Nexora | Módulo Rust, vistas Angular Material, modo consulta, renovación, traslado y continuidad del actualizador. | 2–4 semanas |
| 5 · Operación | Copias, restauración, alertas, rotación, revisión independiente y pruebas en equipos reales. | 1–2 semanas |
| 6 · Despliegue | Cohorte voluntaria, incidencias, comprobación de soporte y publicación gradual con reversión ensayada. | 1–2 semanas |

## Orden recomendado

El total orientativo es de 9,5 a 17 semanas si se ejecuta en serie. La primera inversión debe validar los supuestos difíciles de cambiar. Antes de construir todas las pantallas, demostrar en laboratorio la continuidad de la clave tras actualizar, la identidad de operador en Access y la exclusión de solicitudes simultáneas para una sola plaza.

Empezar con datos sintéticos y entornos separados. En la primera cohorte registrar el resultado de la política sin bloquear. Habilitar restricciones solo en la edición comercial que lo anuncie y para clientes con condiciones aceptadas. Si falla el despliegue, detener nuevas incorporaciones, preservar permisos emitidos y mantener acceso de recuperación a los libros.

---

# Decisiones y referencias

## Valores iniciales propuestos para revisar

1. **Unidad de licencia.** Una plaza por instalación y perfil. Si las cajas funcionan con múltiples cuentas del sistema, priorizar el diseño por máquina antes de comercializar.
2. **Asignación.** Alta manual para el primer equipo y futuras incorporaciones. Admitir invitación automática como opción por contrato.
3. **Trabajo sin red.** Tres días por defecto, un día en política estricta y hasta siete con aprobación. Ninguna ampliación silenciosa.
4. **Salida comercial.** Proteger las nuevas funciones contratadas y garantizar consulta, exportación y recuperación. Decidir las condiciones de transición antes de anunciar precios.
5. **Infraestructura.** Cloudflare Workers con Access para administración y servicio independiente para la autoridad. Validar disponibilidad, cuotas, costes y requisitos de protección de datos antes de contratar.

## Referencias técnicas

1. [Microsoft · Trusted Platform Module](https://learn.microsoft.com/en-us/windows/security/hardware-security/tpm/trusted-platform-module-overview) y [atestación de claves TPM](https://learn.microsoft.com/en-us/windows-server/identity/ad-ds/manage/component-updates/tpm-key-attestation). Distinguir protección y acreditación remota. La segunda referencia describe un entorno de certificación concreto.
2. [Apple · Protección de claves con Secure Enclave](https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave) y [clave de firma P-256](https://developer.apple.com/documentation/cryptokit/secureenclave/p256/signing/privatekey).
3. [W3C · Web Authentication](https://www.w3.org/TR/webauthn-3/) para la aprobación administrativa. Su funcionamiento en el dominio definitivo requiere una prueba específica.
4. [AWS KMS · Especificaciones de claves](https://docs.aws.amazon.com/kms/latest/developerguide/asymmetric-key-specs.html). Ejemplo de proveedor para comparar, sin selección contractual.
5. [Cloudflare · Validación de JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) y [configuración de túneles](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/).
6. [Unión Europea · Reglamento 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj/spa), en particular artículos 5, 6, 13, 25 y 32. La propuesta requiere revisión jurídica según el tratamiento real.

También se ha consultado la guía local de ChatGPT Sites sobre identidad, secretos y ejecución de Workers, y el inventario de capacidades disponible en esta sesión. El informe no presupone permisos de administración ni acceso a datos de clientes.
