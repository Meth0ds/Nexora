# Nexora · Rediseño del panel de licencias

**Informe de producto, diseño y ejecución** · Propuesta para la rama de licencias · Revisión sobre `cbd6fd6` y los cambios locales de supervisión.

[Probar la maqueta interactiva](prototipo.html) · [Código del panel](../../commercial/panel/app/) · [Autoridad](../../commercial/authority/src/) · [Entrega web](../../commercial/cloudflare/build.mjs)

## Estado de la implementación

[Escritorio](capturas/1440.png) · [Móvil](capturas/390.png) · [Tema oscuro](capturas/dark.png)

Estas capturas corresponden al cliente compilado con datos ficticios. El prototipo HTML del informe se conserva como referencia histórica. La implementación actual usa React para el estado y los componentes oficiales de `@material/web` 2.4.1 para los controles. Incluye `md-dialog`, `md-tabs`, `md-list`, `md-chip-set`, campos, selectores, botones, interruptores, casillas, progreso, `md-icon` con Material Symbols Rounded locales y `md-filled-card` del paquete experimental Labs. El mapa de plazas, la estructura adaptativa y la cronología combinan HTML semántico y CSS. La autenticación del dispositivo sigue a cargo del sistema operativo.

El cliente descarga la consola después de verificar la sesión y Supervisión al abrirla. Con gzip, el primer acceso requiere unos 105 kB de JavaScript frente a 147 kB en la primera compilación sin dividir de este rediseño. Esta medida excluye CSS, red y tiempo de autenticación.

### Verificación reproducible

Desde `commercial/cloudflare`, ejecutar `npm run check`, `npm run integration` y `npm run layout` en ese orden. La integración usa PostgreSQL aislado, identidad de prueba y llave virtual. La prueba visual usa Chromium, WebKit y Firefox de Playwright. La variable opcional `PANEL_SHOTS` indica un directorio para capturas con datos ficticios. Desde `commercial/authority`, ejecutar `node --test --test-concurrency=2 test/*.test.mjs test/*.integration.mjs` con las utilidades de PostgreSQL disponibles.

### Salida controlada

La validación local no sustituye al piloto del apartado 11. Antes de ampliar el acceso se deben comprobar OTP y WebAuthn con dispositivos reales, lectores de pantalla, recuperación con el servicio de producción y reversión. Registrar los resultados de las 48 horas de observación. Desplegar primero la autoridad con el contrato de consulta de operaciones y después el Worker junto con todos sus recursos. Conservar la versión previa para revertir el cliente sin modificar el historial.

## 1. Decisión de producto

Al abrir el panel, el operador debería poder responder en segundos a tres preguntas. ¿Qué equipo espera autorización? ¿Queda una plaza utilizable ahora? ¿Cómo sé si se aplicó el cambio que acabo de firmar?

Propongo abrir directamente **Licencias**, con búsqueda y filtros de trabajo a la izquierda y la ficha seleccionada a la derecha. La pieza central es un mapa de plazas que distingue equipos activos, reservas temporales y plazas libres. La solicitud pendiente se muestra junto a la capacidad. Una franja de actividad permite comprobar el resultado sin abandonar la ficha. Las incidencias del servicio tienen una vista propia y aparecen en contexto cuando afectan al trabajo.

La primera entrega útil comprende acceso, lista, ficha, aprobación y comprobación del resultado. Las fases siguientes completan emisión, políticas, revocaciones, actividad, administración y supervisión. Se conserva el modelo comercial de Nexora. La app Angular/Tauri recibe las decisiones por los mecanismos actuales de la autoridad. El rediseño se aplica al panel web.

### Cómo evaluar la propuesta

En la maqueta, abre Estudio Norte. De sus cuatro plazas, dos están en uso, una está reservada y una está libre. Revisa el portátil, simula la aprobación y comprueba el historial. Reinicia y selecciona «Resultado sin confirmar». El botón de revisión queda bloqueado hasta la consulta. Prueba también el filtro de vencimientos, el tema oscuro y la navegación a una columna.

La maqueta utiliza HTML, CSS y JavaScript locales con iconos Lucide y datos ficticios. Modela la interacción principal. La autenticación, las firmas, el servicio de conciliación y las demás pantallas se especifican en el plan. El selector de fallos pertenece exclusivamente a la demo.

## 2. Diagnóstico del código

| Evidencia | Impacto para el operador | Decisión |
|---|---|---|
| El [empaquetador](../../commercial/cloudflare/build.mjs) monta Access con React, obtiene la identidad en /identity y copia una hoja global. | Trabajar solo en la página Next de Sites dejaría fuera la entrada que usa Cloudflare. | Diseñar y probar sobre la entrada real del Worker, incluido el arranque antes de React. |
| [Console](../../commercial/panel/app/console.tsx) reúne filtros, selección, acciones, historial y diálogos en unas 765 líneas. | Una actualización de la lista puede afectar a la ficha o al formulario abierto. | Separar consultas, selección, borrador y operación firmada. |
| [Access](../../commercial/panel/app/access.tsx) y [client](../../commercial/panel/app/client.ts) procesan los errores por separado y esperan JSON. | Una interrupción, una página HTML de acceso o un fallo de lectura pueden acabar en avisos poco precisos. | Unificar transporte y clasificación de errores. Mantener el bloqueo de privacidad y comprobar de nuevo la sesión. |
| El [dashboard](../../commercial/authority/src/dashboard.mjs) devuelve 30 licencias por página, 25 eventos de la ficha y los equipos asociados. | La búsqueda local sobre una página daría resultados incompletos. | Mantener filtros en servidor, navegación paginada y una selección inequívoca. |
| La autoridad cuenta como ocupadas las plazas en retirada cuya reserva continúa vigente. La lista de solicitudes usa una ventana de 24 horas. | El operador puede esperar una liberación inmediata o interpretar una solicitud como una plaza consumida. | Separar las cuatro cantidades y mostrar la fecha efectiva. |
| La [administración](../../commercial/authority/src/admin.mjs) separa emisión e invitación. El código se devuelve una sola vez. | Si se pierde la respuesta, repetir puede dejar varias invitaciones válidas. | Mostrar dos pasos independientes y recuperar el estado mediante una consulta autenticada. |
| El [Worker](../../commercial/cloudflare/worker.mjs) y el [intermediario](../../commercial/panel/app/api/control/forward.ts) restringen origen, operaciones y sesión. La llamada a la autoridad tiene un límite de 15 segundos. | Un corte puede ocurrir después de confirmar el cambio en PostgreSQL. | Incorporar el estado «Resultado sin confirmar». Conservar las restricciones al añadir lecturas. |

Se aprovechan los módulos existentes de capacidad, políticas, llaves, operadores, registro de acceso y supervisión. Las observaciones provienen de la lectura del código. Los objetivos de usabilidad se medirán en la primera fase.

## 3. Material Design 3 Web y personalidad visual

La [guía de Google para Web](https://m3.material.io/develop/web) indica que Material Web está en mantenimiento y que Material 3 Expressive carece de implementación web oficial. La recomendación es mantener React 19 y adoptar **Material Design 3 con componentes de @material/web** donde su comportamiento esté verificado. La identidad visual se define mediante variables CSS propias conectadas a los [tokens de Material Web](https://material-web.dev/theming/material-theming/). El [repositorio oficial](https://github.com/material-components/material-web) documenta el estado de mantenimiento.

### Sistema de componentes

| Necesidad | Implementación propuesta | Comprobación previa |
|---|---|---|
| Botones, campos, casillas, chips y progreso | Importaciones individuales de Material Web encapsuladas en componentes React tipados | Eventos nativos, etiquetas, foco, valores controlados, composición de texto, FormData y validación |
| Confirmación sensible y OTP | Diálogo nativo y campo de código de un solo uso con estilo M3. Evaluar md-dialog en la prueba técnica | Escape, retorno del foco, autocompletado, pegado y convivencia con la ventana WebAuthn |
| Navegación, listado, mapa de plazas y cronología | HTML semántico y CSS con variables del tema | Orden de lectura, teclado, zoom, traducciones largas y reducción de movimiento |
| Menús, pestañas y avisos | Adaptador Material Web donde pase las pruebas. Alternativa semántica local por control | Flechas, cierre exterior, lector de pantalla y anuncios sin duplicar |

La biblioteca se empaquetará desde npm mediante esbuild con versiones fijadas y recursos locales. El prototipo técnico comprobará la compatibilidad con los estilos del Shadow DOM, los permisos del Worker y los navegadores soportados. No ampliar la política de seguridad para resolver un problema visual. Si un componente falla, sustituir solo su adaptador. [Integración oficial](https://material-web.dev/about/quick-start/).

### Dirección de arte

- **Color.** Índigo para acción y selección, verde mineral para acceso concedido, ámbar tramado para reserva, rojo para pérdida de acceso o error bloqueante. El texto y el icono explican cada estado.
- **Tipografía.** Probar Manrope 550–650 en títulos y una fuente de sistema en controles y tabla. Servir la fuente localmente con licencia incluida. Usar cifras tabulares en fechas y capacidad. Referencias de tamaño en píxeles para título de sección 32/40, ficha 24/32, cuerpo 16/24, filas 14/20 y metadatos 13/18. Implementar en rem.
- **Superficies.** Fondo tonal, dos superficies principales de 24–28 px de radio, secciones internas de 16 px y separación en múltiplos de cuatro. Reservar la sombra para capas flotantes. Una acción principal por contexto, con texto explícito.
- **Movimiento.** Transiciones de 160–220 ms para selección, filtros y ficha. La barra actualiza segmentos solo tras confirmación. Respetar movimiento reducido y omitir transiciones al ocultar datos.
- **Temas.** Sistema, claro y oscuro. Preferencias locales limitadas a tema y densidad. Un cambio de cuenta reinicia el estado de trabajo.

| Rol cromático | Claro | Oscuro |
|---|---|---|
| Fondo / superficie | #F4F6FB / #FFFFFF | #10141E / #1C2332 |
| Texto principal / secundario | #17233C / #505C71 | #EEF1FF / #BBC5DC |
| Acción / selección | #3E49AD / #E6E8FF | #BEC4FF / #323C77 |
| Concedido / fondo | #006954 / #CFF7E7 | #8CE4C5 / #144739 |
| Reservado / fondo | #794500 / #FFEDC7 | #FFDC99 / #523B16 |
| Peligro / fondo | #A32229 / #FFE2E1 | #FFB4AB / #67171A |

Estos colores son el punto de partida. Medir cada combinación en reposo, foco, selección, error y modo oscuro antes de aprobarla.

## 4. Arquitectura de información y adaptación

**Licencias** incluye clientes, solicitudes, equipos y vencimientos. **Actividad** agrupa el historial por licencia y los accesos permitidos. **Servicio** reúne incidencias, firma, auditoría y copias. **Administración** contiene operadores y permisos. **Mi cuenta** permite consultar el rol, gestionar llaves donde proceda, bloquear el panel y cerrar la sesión. Mostrar el entorno de producción o pruebas de forma permanente.

| Anchura propuesta | Comportamiento |
|---|---|
| Desde 1200 px | Barra lateral de navegación, lista de 360–440 px y ficha flexible. La cabecera de la ficha permanece visible al consultar el historial. |
| 900–1199 px | Navegación compacta y dos columnas si la ficha mantiene 480 px útiles. En otro caso, abrir la ficha a pantalla completa. |
| 600–899 px | Lista y ficha sucesivas, filtros en hoja modal, acciones secundarias en menú. |
| 320–599 px | Una columna, navegación inferior para destinos frecuentes y «Más» para los restantes. Diálogo de emisión a pantalla completa. Acciones visibles por encima del teclado y áreas seguras. |

La decisión de dividir la vista depende del ancho disponible tras zoom y navegación. Al volver, recuperar filtro, posición y foco de la fila. Si una acción elimina la fila del filtro, conservar el resultado y ofrecer «Siguiente pendiente». Evitar seleccionar automáticamente otro cliente para una operación ya iniciada. Dar a Atrás y Escape un comportamiento predecible. Los enlaces y el historial de navegación omitirán búsquedas privadas, códigos y motivos.

## 5. Recorridos funcionales

### Entrada y seguridad personal

1. Mostrar «Comprobando identidad» al abrir. Si se requiere Cloudflare Access, ofrecer volver a entrar por el origen conocido. Explicar por separado los pasos de identidad, autenticador y llave de seguridad.
2. Para OTP, usar un campo con etiqueta visible, teclado numérico y pegado completo. Limpiar el código tras la comprobación. Mostrar la hora de desbloqueo solo cuando la confirme el servidor.
3. Distinguir alta inicial, configuración pendiente, ventana cerrada y operador sin autorización. Mostrar la referencia de operador en un área secundaria con acción de copia y alternativa manual. El QR desaparece al cerrar, bloquear o caducar.
4. Si falta llave, indicar cuál es el siguiente paso según el rol. Si la ventana cerró, ofrecer «Comprobar de nuevo» y explicar quién puede abrirla. La incorporación de otra llave requiere la aprobación actual. Proteger la última llave.
5. Conservar la ocultación al cambiar de pestaña y la revalidación al volver. Al bloquear, desmontar los datos privados, cancelar consultas y descartar respuestas de la sesión anterior. Diferenciar bloqueo local de cierre de sesión confirmado.

### Lista, búsqueda y ficha

Buscar por cliente, identificador y equipo con la consulta actual de 200 ms, cancelación de lecturas obsoletas y control de secuencia. Ofrecer filtros para todas, activas, solicitudes, próximas a vencer en 30 días, caducadas, suspendidas, revocadas y permisos sin conexión que vencen en 24 horas. Aclarar si un contador corresponde al total o a la búsqueda. Distinguir primera visita, cero coincidencias, error de consulta y lista vacía por permisos.

Cada fila presenta cliente, identificador corto, plazas libres y la excepción más relevante. En la ficha, exponer identificador completo bajo demanda, vigencia, estado, reglas de aprobación y última consulta. Evitar confundir vencimiento de la licencia, duración del permiso local y última comunicación del equipo. «Último contacto» no acredita conexión actual.

### Mapa de plazas y equipos

Usar bloques individuales hasta 12 plazas. Por encima, agrupar proporcionalmente con totales legibles. Las cifras siempre proceden de una misma revisión. Al seleccionar un tramo, filtrar equipos y ofrecer «Ver todos». La reserva se representa con trama y fecha de liberación. La solicitud pendiente aparece fuera de la barra. Si existe reducción programada, mostrar capacidad actual, objetivo y momento efectivo calculado por el servidor. Si faltan datos, pedir actualización y bloquear los cambios dependientes.

En cada solicitud, ver alias, plataforma, referencia, cliente y efecto sobre la capacidad. Solicitar a la autoridad la fecha de solicitud y caducidad si se requiere cuenta atrás. Validar de nuevo al confirmar. Una aprobación concurrente debe explicar qué cambió y ofrecer revisar la ficha. Una retirada indica el plazo residual del permiso sin conexión y cuándo quedará libre la plaza.

### Emitir, invitar y recuperar

- **Emitir.** Cliente, plazas, fecha y zona horaria, política de aprobación, horas sin conexión y motivo. Mostrar un resumen editable antes de pedir la llave. Tras la confirmación, abrir la ficha emitida y ofrecer «Crear invitación».
- **Invitar.** Explicar que el código se muestra una vez y vence a las 24 horas. Ofrecer copiar, selección manual y cierre explícito. Confirmar «Copiado» tras resolver la API del portapapeles. Ocultar el código al bloquear. Si se pierde, indicar el alcance real de «Anular invitaciones pendientes» antes de crear otra. Actualmente afecta al conjunto de invitaciones sin consumir de la licencia.
- **Cambiar condiciones.** Comparar antes y después, explicar la repercusión sobre invitaciones y permisos vigentes. Al reducir capacidad, indicar cuántos equipos seleccionar y calcular la fecha efectiva con datos de la autoridad. Bloquear la firma si cambia la revisión.
- **Suspender, reanudar y revocar.** Mantener separada la acción irreversible, exigir motivo y confirmación del identificador actual cuando corresponda. Etiquetar el botón final con la acción exacta. Mostrar el efecto sobre la próxima conexión y la posible vigencia de permisos ya emitidos. Evitar ofrecer «Deshacer» para operaciones definitivas.

### Roles y visibilidad

| Rol | Experiencia propuesta |
|---|---|
| Propietario | Gestión completa según la autoridad, cambios críticos, operadores, llaves y supervisión. |
| Gestor | Emisión, invitaciones, solicitudes, ampliaciones y renovaciones permitidas. Mostrar límites efectivos, incluidos el tope de 25 plazas y restricciones de política y vigencia. |
| Soporte | Consulta y diagnóstico con el historial redactado por el servidor. Excluir motivos privados e identidad completa de actores. |
| Auditor | Consulta, actividad global de accesos y servicio según permisos. |

Las restricciones finales pertenecen a la autoridad. Centralizar en el panel las capacidades de presentación y contrastarlas con pruebas por rol. Para reglas cambiantes, añadir capacidades calculadas por la autoridad por ficha. Frente a un cambio de rol, invalidar datos, menús y acciones pendientes.

## 6. Errores, recuperación y certeza del resultado

Separar los fallos de lectura de la fase exacta de una operación. La secuencia de un cambio es **editar → revisar → preparar → confirmar con llave → enviar → confirmar resultado → actualizar ficha**. Solo el envío puede dejar un cambio de negocio incierto. Una confirmación positiva seguida de un fallo de refresco mantiene el éxito de la operación.

| Situación | Mensaje y superficie | Recuperación |
|---|---|---|
| Campo inválido | «Elige una fecha posterior a hoy» bajo el campo | Conservar el formulario, enfocar el primer error y asociar la explicación. |
| OTP rechazado o bloqueado | Aviso en el acceso con el próximo paso | Esperar un código nuevo o el plazo confirmado. Evitar reenvío automático. |
| Sesión expirada o respuesta HTML de Access | Pantalla privada de reentrada | Ocultar datos, limpiar sesión y verificar identidad antes de repetir una lectura. |
| Sin permisos | «Tu cuenta ya no permite esta acción» en el contexto | Recargar permisos y cerrar acciones incompatibles. |
| Llave ausente, cancelada o incompatible | Mensaje en el diálogo según la etapa y la causa conocida | Mantener borrador seguro y ofrecer una nueva comprobación iniciada por el usuario. |
| Revisión o equipo cambiado | «Otro operador actualizó esta ficha» | Comparar cambios con la versión vigente. Revisión y firma nuevas para otro contenido. |
| Capacidad agotada o reserva | Mostrar ocupación, próxima liberación conocida y opciones autorizadas | Revisar equipos, esperar o ampliar si el rol lo permite. |
| Límite de solicitudes | Aviso persistente con tiempo de espera al recibirlo | Respetar Retry-After si llega. Frenar consultas repetidas y permitir reintento al vencer. |
| Red, tiempo agotado o JSON inesperado al leer | Resumen en la zona afectada y hora de última consulta | Un reintento acotado con espera variable para lecturas transitorias. Bloquear decisiones con datos desactualizados. |
| Conexión perdida después de enviar | «Falta confirmar si se aplicó el cambio» en aviso persistente | Consultar la operación original. Impedir una segunda emisión, retirada o invitación accidental. |
| Cambio confirmado y ficha desactualizada | «Cambio guardado. Falta actualizar la ficha» | Repetir exclusivamente la consulta. |
| Copia fallida o código irrecuperable | Mensaje junto al código o aviso persistente tras su pérdida | Selección manual o anulación explícita con su alcance y nueva invitación. |
| Fallo inesperado de interfaz | Vista de recuperación del módulo y referencia de incidencia | Mantener navegación segura, reabrir el módulo y preservar el estado incierto. |

Reservar los avisos breves para resultados reversibles o informativos. Las decisiones pendientes y los errores que requieren intervención siguen visibles. Usar una única región de estado por acción. El diálogo contiene sus propios errores. Nunca mostrar trazas, cabeceras internas o detalles de base de datos.

### Contrato técnico propuesto

Unificar el transporte de acceso y operaciones en una función con validación en tiempo de ejecución, tiempo límite por etapa, cancelación para lecturas y errores tipados. Conservar códigos ya existentes como `otp_required`, `stale`, `binding_changed`, `capacity`, `select_devices` y `key_changed`. Incorporar como metadatos opcionales origen, etapa, referencia aleatoria y espera autorizada. Mantener la compatibilidad con respuestas antiguas. El Worker debe conservar únicamente metadatos permitidos.

La autoridad ya usa una operación por actor e identificador. Proponer una lectura autenticada de estado por `op` y actor actual, con comprobación de permisos vigentes. Devolver solo estado, recurso, revisión y hora permitidos. Añadirla explícitamente al intermediario, autoridad, tipos y pruebas. Una ausencia temporal de registro puede corresponder a una transacción en curso. Mantener «Sin confirmar» hasta resolverla. Si el mismo operador vuelve tras perder la sesión, ofrecer consulta de sus operaciones recientes desde el servidor.

Conservar un identificador por intención inmutable. Un cambio de contenido tras un intento requiere otra intención y aprobación. Nunca reutilizar la prueba WebAuthn ni repetir automáticamente una escritura. Las respuestas duplicadas coincidentes se procesan una vez. Los códigos de invitación, OTP, QR y credenciales quedan excluidos de registros, almacenamiento web, direcciones y referencias de incidencia.

## 7. Eventos, avisos e incidencias

### Tres vistas con responsabilidades distintas

| Fuente | Pregunta que responde | Interacción |
|---|---|---|
| Actividad comercial de la ficha | ¿Qué cambió en esta licencia y en qué equipo? | Cronología descendente, filtro de equipo, fecha y tipo cuando el servidor lo admita, antes y después, motivo y actor autorizados. |
| Registro de acceso | ¿Quién entró, dio de alta una llave o modificó permisos? | Vista personal o global según rol. Filtrar alertas y cambios de operador. Separar identidad de acceso y aprobación de una operación. |
| Supervisión | ¿Qué impide trabajar con normalidad? | Fallos de firma y renovación, cola de auditoría, directorio de firma, copias y reservas próximas a vencer. Mostrar hora de la medición, alcance y acción disponible. |

Mantener al principio cada fuente en su vista con navegación cruzada. La búsqueda global por fecha, tipo y cliente requiere consulta nueva, permisos en servidor y paginación estable. Evitar descargar todas las fichas para simular una vista global. Los fallos del navegador son diagnósticos y nunca se presentan como evidencia de una revocación o aprobación.

### Comportamiento ante eventos

- Tras una acción confirmada, invalidar en conjunto ficha, equipos, totales y actividad afectados. Conservar filtros y foco. Si llega una revisión posterior durante una edición, marcar el borrador para revisión y bloquear su confirmación.
- Durante la consulta del historial, acumular «Hay 3 eventos nuevos» y mostrar los nuevos al pulsar. Mantener el ancla visual y el cursor del tramo anterior. Agrupar por día local, indicar zona horaria y ofrecer hora exacta con UTC en el detalle.
- Usar claves compuestas por fuente e identificador. Conservar identificadores grandes como cadenas y ordenar por la secuencia del servidor. Para una vista combinada futura, ordenar por instante, fuente e identificador con cursor opaco. Aceptar huecos de secuencia. Ante un tipo desconocido, mostrar «Actividad registrada» y una referencia segura.
- Reutilizar la comprobación de sesión actual cada 30 segundos. Actualizar datos bajo demanda, al confirmar y al recuperar visibilidad tras revalidar. Evaluar una lectura incremental cada 60 segundos en pantallas activas, con pausa en segundo plano, cancelación, espera progresiva y límite de una solicitud simultánea por recurso. Medir consumo antes de ampliarla. La primera versión puede funcionar con consultas normales.
- Agrupar fallos repetidos por recurso y causa con primer y último instante y número de repeticiones. Un aviso se resuelve cuando lo acredita una lectura actual. «Visto» y «Resuelto» tienen significados distintos. Posponer la persistencia de acuses hasta definir responsables y permisos.

### Prioridades de atención

| Nivel | Ejemplo | Presentación y destino |
|---|---|---|
| Bloqueante | Sesión inválida o firma requerida sin llave | Proteger la pantalla o detener la acción y dirigir al paso de recuperación. |
| Alta | Resultado incierto, directorio caducado o firma interrumpida | Mensaje permanente en la operación o en Servicio. Enlace a comprobación. |
| Atención | Solicitud nueva, reserva pendiente, copia atrasada o vencimiento próximo | Contador que abre el filtro correspondiente. Mostrar el plazo y la zona. |
| Informativa | Aprobación confirmada, condiciones actualizadas | Mensaje breve y entrada de actividad cuando la autoridad la registre. |

Mostrar por separado antigüedad de copia local, actividad posterior, confirmación externa y último ensayo de restauración si hay evidencia. Una fecha reciente de archivo por sí sola resulta insuficiente para certificar la recuperación. Para indisponibilidad del Mac mostrar «Servicio de licencias sin respuesta» con la hora de la última consulta y evitar atribuir el fallo a una causa que el navegador desconoce.

## 8. Arquitectura de implementación

1. **Entrada web.** Separar el arranque en un módulo compilado por [build.mjs](../../commercial/cloudflare/build.mjs). Mantener /identity, /api/control, las comprobaciones del Worker y los recursos en el propio origen. Revisar la entrega de fuentes si se incorporan. Incluir estados de fallo de arranque y recurso ausente.
2. **Interfaz.** Crear carpetas de componentes, temas y funciones dentro de [app](../../commercial/panel/app/). Dividir Console progresivamente en navegación, lista, ficha, equipos, historial y operación. Reutilizar controladores de capacidad y política tras extraer las validaciones compartidas. Hacer que la hoja global solo contenga normalización, variables y estilos base. Aislar el resto por componente.
3. **Datos.** Mantener el contrato de [client.ts](../../commercial/panel/app/client.ts) detrás de adaptadores para acceso, consultas y órdenes. Estado mínimo por vista, identificador de sesión y número de petición. Ignorar respuestas de sesiones anteriores incluso si contestan tarde. Las consultas visibles dentro de la sesión pueden compartir memoria efímera.
4. **Cambios de servidor.** Empezar por contratos aditivos para conciliación, fecha de solicitudes y capacidades. Después, filtros de eventos y cursores si los volúmenes lo justifican. Medir consultas con conjuntos sintéticos, índices y paginación antes de ampliar el histórico. Una migración de datos requiere prueba de recuperación y compatibilidad con el panel anterior.
5. **Observabilidad.** Medir tiempo hasta primera lista, cambios de ficha, errores por etapa, conciliaciones y latencia de firma separando el tiempo humano. Recoger categorías y duraciones agregadas. Excluir nombres de clientes, códigos, motivos, cuerpos, credenciales y contenido del portapapeles. Definir acceso y retención antes de activar telemetría.
6. **Defensa.** Mantener el bloqueo de acceso, origen, cookie segura, autorización de cada operación, prueba WebAuthn, HMAC del intermediario y límites. Controlar el foco al cerrar una ventana de autenticación. Omitir caché persistente del contenido privado. Impedir que el modo de demostración se incluya en los activos de producción.

## 9. Plan por fases y dependencias

Estimación inicial para una persona con dedicación completa. Incluye desarrollo y comprobaciones de cada fase. Revisar después de medir el estado actual. Las jornadas son esfuerzo previsto y excluyen esperas externas.

| Fase | Entrega | Criterio para avanzar | Jornadas |
|---|---|---|---:|
| 0 · Referencia | Inventario de pantallas, permisos y errores. Capturas por rol y dimensión. Medición de seis tareas frecuentes. | Recorridos reproducibles con datos sintéticos, versiones y métricas iniciales. | 1–2 |
| 1 · Base M3 | Variables, temas, tipografía, navegación y prueba de campos, diálogo y firma. | Formulario, foco, teclado, WebAuthn y compilación del Worker verificados en los navegadores objetivo. | 3–4 |
| 2 · Acceso y transporte | Identidad, OTP, llaves, bloqueo, errores tipados, recuperación de sesión y límites. | Fallos de red, sesión y permisos distinguibles. Pantallas ocultas tras bloqueo. | 3–4 |
| 3 · Trabajo diario | Búsqueda, lista, ficha, mapa de plazas, solicitudes y lectura de eventos. | Selección y filtros estables, reserva visible y navegación móvil completa. | 4–6 |
| 4 · Operaciones | Conciliación por operación, alta, invitación, aprobación, reducción, renovación, suspensión y revocación. | Una operación lógica por intención. Prueba de pérdida de respuesta y concurrencia superada. | 5–7 |
| 5 · Actividad y servicio | Historial, accesos, filtros, avisos y diagnóstico de incidencias. | Eventos ordenados y deduplicados, privacidad por rol y recuperación de desconexión probadas. | 3–5 |
| 6 · Administración | Operadores, ventanas de alta, llaves adicionales, permisos y cambios de rol. | Matriz completa y pérdida de privilegios durante una sesión verificadas. | 2–3 |
| 7 · Validación y salida | Pruebas integradas, accesibilidad, rendimiento, despliegue gradual y ensayo de reversión. | Todos los criterios críticos aprobados y vuelta a la versión anterior demostrada. | 3–5 |
| **Total** | **Rediseño completo** | **Reestimación tras la fase 0** | **24–36** |

**Orden práctico.** Primero validar la biblioteca y el flujo de firma. Definir la conciliación desde la fase 2 para que la ficha de la fase 3 conozca los estados posibles. Entregar un recorrido vertical de aprobación al principio de la fase 4. Completar operaciones irreversibles al final de esa fase. La fase 5 puede empezar con el historial ya disponible. La integración final requiere todas las anteriores.

## 10. Pruebas y definición de terminado

### Casos de aceptación obligatorios

| ID | Escenario | Resultado esperado |
|---|---|---|
| A01 | Identidad válida, sesión expirada, operador deshabilitado y cambio de pestaña | Recuperación coherente y ausencia de datos sensibles tras bloqueo o navegación atrás. |
| A02 | OTP incorrecto, reutilizado, bloqueado y alta caducada | Mensaje específico, próximo paso y límites del servidor respetados. |
| A03 | Alta de llave, cancelación de Touch ID, retirada de la última llave | El operador recupera el foco. La última llave conserva su protección. |
| A04 | Búsqueda rápida, página vacía, selección y respuesta tardía | Cada ficha corresponde al cliente elegido. Volver conserva el contexto. |
| A05 | Dos operadores aprueban la última plaza | Una única aprobación válida y un conflicto comprensible para el segundo. |
| A06 | Reducir de cuatro a dos con reservas y cambio de fecha | Selección exacta de equipos y fecha efectiva coherente tras recargar. |
| A07 | Doble pulsación, interrupción antes del envío y pérdida tras confirmar | Sin duplicados. Diferenciación entre cancelado, pendiente de verificar y confirmado. |
| A08 | Invitación desconocida tras perder respuesta y portapapeles denegado | El secreto se muestra una sola vez. Recuperación explícita con advertencia del alcance. |
| A09 | Suspender, reanudar, revocar y consultar desde la app de escritorio | Registro correcto y explicación de permisos locales vigentes hasta actualización o caducidad. |
| A10 | Historial con dos páginas, entradas nuevas, evento desconocido y cambio horario | Sin duplicados ni pérdida del foco. Fechas inequívocas y paginación estable. |
| A11 | Mac inaccesible, respuestas HTML, 429, 5xx y copia atrasada | Sesión protegida, diagnóstico prudente y frecuencia de consulta acotada. |
| A12 | Cuenta de soporte o auditor intenta una operación restringida | Interfaz adecuada al rol y denegación independiente en la autoridad. |
| A13 | 320 px, zoom, teclado virtual, modo oscuro, nombres largos y movimiento reducido | Acciones completas, texto legible y foco visible sin desbordamiento de página. |

### Calidad medible

- **Accesibilidad.** Objetivo [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/). Contraste mínimo de 4,5 a 1 en texto normal y 3 a 1 en texto grande y elementos gráficos esenciales. Objetivos táctiles internos de 44–48 px, teclado completo, ampliación al 200 %, redistribución a 320 px, VoiceOver en Safari y NVDA en Windows. Revisar especialmente componentes con Shadow DOM y alertas.
- **Rendimiento.** Medir el paquete comprimido de referencia y justificar crecimientos superiores al 15 %. Objetivo inicial de interacción local inferior a 200 ms en el percentil 75. Separar tiempo de red y espera de llave. Cargar supervisión bajo demanda. Preparar la división del paquete en esbuild y probar que el Worker sirva todos los recursos resultantes.
- **Usabilidad.** Medir buscar un equipo, aprobar la última plaza, emitir e invitar, explicar una reserva, comprobar una revocación y recuperar un resultado incierto. Objetivo de al menos 90 % de tareas completadas sin ayuda y cero acciones destructivas por error en el ensayo. Registrar duración y confusiones con usuarios representativos y revisar tras dos rondas.
- **Automatización.** Unitarias para capacidad, permisos y errores. Pruebas de componentes con teclado, estados y temas. Integración del Worker con PostgreSQL aislado y pruebas de contratos viejos y nuevos. Playwright en Chromium, WebKit y Firefox, con capturas a 320, 390, 768, 1024 y 1440 px. Verificación manual de OTP y llaves reales en los equipos objetivo.
- **Aceptación de esta maqueta.** Se comprobó en Chromium y WebKit a esos cinco anchos la ruta de selección, resultado incierto, consulta simulada, aprobación y presencia del evento. El ancho final del documento coincidió con el de la ventana en las diez ejecuciones. Las pruebas del producto real quedan dentro de las fases correspondientes.

## 11. Publicación y reversión

1. Versionar panel, Worker y autoridad. Registrar la versión desplegada y conservar los activos de la anterior. Probar primero sobre un entorno aislado con Access y datos ficticios.
2. Desplegar los contratos aditivos antes del cliente que los necesita. Si faltan capacidades del servidor, deshabilitar la función afectada con explicación. Verificar compatibilidad de clientes de escritorio y permisos existentes.
3. Habilitar la vista nueva mediante configuración del servidor para el propietario y después para un grupo de operadores. Mantener la versión anterior disponible durante el periodo de observación.
4. Revisar durante 48 horas fallos de firma, bloqueos de sesión, resultados inciertos, errores de consulta y tiempo por tarea. Interrumpir ante exposición de datos, autorización indebida, duplicado, pérdida de evidencia o imposibilidad de completar un flujo crítico.
5. Para volver atrás, desactivar la vista nueva o restaurar la versión previa del Worker y sus activos. Mantener los eventos y escrituras válidas. Conciliar operaciones pendientes antes de habilitar repeticiones. Comprobar acceso, listado, ficha y una operación controlada. Retirar código antiguo solo tras validar la estabilidad.

## 12. Primera entrega recomendada

Validar con el propietario un caso completo de Estudio Norte en el entorno de pruebas. Abrir la sesión, localizar la solicitud, explicar la reserva, firmar la aprobación de la última plaza, simular una respuesta perdida y demostrar que la consulta recupera el resultado una sola vez. Ese recorrido comprueba las decisiones de diseño que más afectan al trabajo diario y fija el patrón para todas las operaciones posteriores.
