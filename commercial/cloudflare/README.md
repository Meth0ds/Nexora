# Nexora en Cloudflare

Consultar la [operación del alojamiento temporal en el Mac](MAC.md) para el despliegue actual. Esta guía describe los componentes y los pasos para trasladar la autoridad a otro servidor.

Zero Trust está activo en la organización Nexora. Access protege `licencias.uvh.es` con código por correo, limitado al correo de la cuenta autenticada durante el despliegue. El dominio personalizado del Worker está activo. Se ha comprobado que la raíz, los recursos, la identidad y la API de control redirigen a Access sin sesión.

La aplicación de Access de `control-licencias.uvh.es` tiene una política Service Auth exclusiva del token dedicado al Worker. Sus credenciales están en los secretos del Worker. Quedan pendientes el origen de la autoridad, sus servicios de datos y firma, y la configuración de `PANEL_KEY`. Los dos nombres de API aún no tienen origen operativo.

## Arquitectura

| Host previsto | Destino | Quién entra |
| --- | --- | --- |
| licencias.uvh.es | Worker con recursos estáticos, comprobación del JWT y sesión del panel | Personas autorizadas por Access y por la autoridad de Nexora |
| control-licencias.uvh.es | Túnel hacia el puerto local 8211 | Solo el Worker con identidad de servicio de Access y firma HMAC propia |
| api-licencias.uvh.es | Túnel hacia el puerto local 8212 | Aplicación de escritorio con prueba de posesión de clave |

El panel reutiliza los componentes React de panel/app. No depende de las cabeceras de ChatGPT. El Worker valida la firma y los campos del JWT de Access, usa la referencia cf:equipo:sub como identidad y muestra el correo solo como nombre. El backend sigue siendo la autoridad de las licencias. Se conservan PostgreSQL, el directorio de firma, el material de confianza y la auditoría. Una migración de esos componentes a otros productos requiere pruebas independientes.

## Preparación

Desde commercial, instalar las dependencias con npm ci en authority, panel y cloudflare. Ejecutar npm run check y npm run integration desde cloudflare. El segundo comando prueba el panel empaquetado con Chromium, un JWT de laboratorio, llaves WebAuthn virtuales y PostgreSQL temporal. El navegador intercepta las peticiones del dominio y las procesa en local.

Cloudflare Tunnel permite conectar una máquina existente al plan gratuito. Para empaquetar la autoridad, ejecutar `docker build -t nexora-authority commercial/authority` desde la raíz. La imagen ejecuta el servicio como usuario sin privilegios y espera la configuración de producción del gestor de secretos. En un único host, ejecutar `cloudflared` en la máquina y enlazar los puertos del contenedor solo a su bucle local. Establecer `AUTHORITY_BIND_HOST=0.0.0.0` dentro del contenedor y publicar únicamente `127.0.0.1:8211:8211` y `127.0.0.1:8212:8212`. Fuera del contenedor, el servicio escucha en `127.0.0.1` por defecto. El arranque comprueba la base y prueba la firma en KMS antes de abrir ambos puertos.

La [configuración de Compose](compose.yml) ya incluye ese enlace, el reinicio automático y una comprobación local de ambos puertos. Desde la raíz, indicar mediante `NEXORA_AUTHORITY_ENV_FILE` la ruta absoluta de la configuración protegida fuera del repositorio. Con PostgreSQL inicializado y el firmante disponible, ejecutar `docker compose -f commercial/cloudflare/compose.yml up -d --build`. Si PostgreSQL está en la misma máquina, proporcionar una dirección que sea accesible desde la red privada del contenedor y restringir el acceso a esa red. Comprobar el estado del servicio antes de arrancar el túnel. Con el túnel activo, verificar también desde fuera Access, la activación y la renovación de una licencia sintética.

Para OCI Vault, usar una clave de firma ECDSA P-256 y fijar `LICENSE_SIGNER=oci`, `OCI_KMS_ENDPOINT` (el endpoint criptográfico HTTPS del vault), `OCI_KEY_ID` y `OCI_KEY_VERSION_ID`. El proceso se autentica con el principal de la instancia. Limitar su grupo dinámico a la instancia de la autoridad y conceder solo permiso de firma para la clave designada. Configurar `LICENSE_PUBLIC_JWK` con la clave pública de esa versión y distribuir un directorio autorizado por la raíz. El arranque exige una firma válida de la versión configurada.

Para OCI Object Storage, configurar `AUDIT_PROVIDER=oci`, `OCI_OBJECT_NAMESPACE` y `AUDIT_BUCKET`. El bucket debe ser privado y tener una regla de retención. La instancia de la autoridad solo necesita crear objetos nuevos y leer sus metadatos. La instancia de recuperación necesita listar los eventos y consultar sus sumas SHA-256, sin permisos de escritura. Configurar `OCI_OBJECT_REGION` si el bucket está en otra región. Antes de cambiar el backend de auditoría de una instalación existente, conciliar el historial completo en el destino. Un bucket vacío sirve para iniciar un entorno nuevo.

Después de aplicar las migraciones a la base dedicada, ejecutar [privileges.sql](../authority/src/privileges.sql) con la identidad administradora de PostgreSQL. Asignar `nexora_runtime` al usuario de `DATABASE_URL` y `nexora_backup` a un usuario distinto para las copias. Ambos roles son grupos sin acceso directo. Usar cuentas sin privilegios de administración ni propiedad sobre las tablas. La recuperación opera con una identidad independiente y exclusivamente sobre la copia aislada.

## Activación en orden

1. Completar el [alta de Zero Trust](https://developers.cloudflare.com/cloudflare-one/setup/). Crear una aplicación de Access para licencias.uvh.es que cubra todas las rutas. Permitir solamente las identidades aprobadas. Conservar su audiencia y el nombre del equipo. No habilitar reglas de omisión.
2. Crear otra aplicación de Access para control-licencias.uvh.es con una política Service Auth limitada al [token de servicio](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) dedicado al Worker. No usar la clave global de Cloudflare. Comprobar que la cuenta humana no puede entrar directamente en la API de control.
3. En el host de la autoridad, verificar la copia de seguridad, las migraciones de [la guía comercial](../README.md) y el estado de PostgreSQL. Mantener ambas API en la interfaz local. Configurar PANEL_ORIGIN con https://licencias.uvh.es y rotar PANEL_KEY al cambiar de proveedor del panel. Mantener las claves de firma del producto separadas de esta rotación.
4. Crear el túnel dedicado y adaptar [la plantilla](tunnel.example.yml) fuera del repositorio. Validar las reglas de entrada antes de asociar los dos nombres de API al túnel. Aplicar límites de tráfico y comprobar desde fuera que el host público de dispositivos solo entrega los dos comandos previstos. Nunca publicar los puertos de PostgreSQL ni los de la autoridad directamente.
5. Con el Wrangler del proyecto, establecer como secretos del Worker ACCESS_TEAM, ACCESS_AUD, CONTROL_CLIENT_ID, CONTROL_CLIENT_SECRET y PANEL_KEY mediante wrangler secret put. ACCESS_TEAM es la etiqueta anterior a .cloudflareaccess.com. ACCESS_AUD pertenece a la aplicación del panel. No pegar valores en el chat, no ponerlos en el código y no cargar credenciales generales del proveedor en el Worker.
6. Antes de desplegar, comprobar que la política de Access cubre el dominio personalizado declarado en wrangler.jsonc. Ejecutar las comprobaciones y desplegar con ../panel/node_modules/.bin/wrangler deploy --keep-vars desde este directorio. Verificar que la raíz, los recursos, /identity y /api/control quedan protegidos. No habilitar workers.dev ni las URL de vista previa.
7. Tras verificar por separado la identidad del primer propietario, crear su referencia de operador de Cloudflare en la autoridad y habilitar un alta OTP y otra de llave de duración limitada. Registrar la segunda llave. No renombrar operadores anteriores ni copiar sus factores. La semilla OTP está vinculada al identificador y WebAuthn al dominio anterior. Archivar el historial de las identidades anteriores y deshabilitarlas durante el cambio, sin cancelar licencias.
8. Antes de cambiar la compilación comercial a NEXORA_COMMERCIAL_ORIGIN=https://api-licencias.uvh.es, probar una licencia sintética con aprobación, reserva, renovación, desconexión, suspensión, reanudación, retirada y revocación en las plataformas admitidas. Comparar las referencias y la ocupación de las licencias existentes. Mantener el origen anterior de dispositivos durante la transición si hay clientes que lo usan.

## Reversión

Desconectar la ruta del Worker si falla Access. Cerrar las sesiones administrativas, rotar las credenciales de servicio y revisar el registro antes de volver a activar el panel anterior. Mantener una sola autoridad operativa y la base actual. Una copia antigua podría deshacer revocaciones. No retirar el origen de dispositivos ni borrar operadores por un fallo del panel.

Referencias de Cloudflare sobre [JWT de Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/), [rutas de túnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/) y [dominios de Workers](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).
