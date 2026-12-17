# Alojamiento temporal de Nexora en macOS

Cloudflare Access controla la entrada al panel y al origen administrativo. Cloudflare Tunnel conecta los dos dominios de la autoridad con el Mac. PostgreSQL y las dos API escuchan en el bucle local. Docker Desktop proporciona la base persistente y launchd arranca la autoridad y el conector en la sesión del usuario.

## Datos y procesos

- La carpeta privada `~/.local/share/nexora-licencias` contiene la configuración de ejecución, el token del túnel, el archivo de auditoría local y las referencias de firma. Conservarla fuera del repositorio. La referencia de firma solo funciona en el Secure Enclave de este Mac.
- PostgreSQL usa el volumen Docker `nexora-licencias-postgres`. Su cuenta de servicio tiene los permisos de `nexora_runtime`. Para poner en marcha la autoridad, Docker Desktop debe estar activo y el usuario debe haber iniciado sesión. El Mac debe mantenerse encendido, despierto y conectado.
- La autoridad usa `LICENSE_SIGNER=mac` y `AUDIT_PROVIDER=local`. Compilar el firmante con `swiftc -O commercial/authority/src/mac-signer.swift -o RUTA_PRIVADA`. Su comando `create` escribe un identificador protegido por hardware e imprime el punto público SEC1 en base64. El comando `sign` recibe un mensaje binario por la entrada estándar y devuelve la firma DER.
- El archivo de auditoría local verifica SHA-256 y evita sobrescribir eventos al reintentar. En este alojamiento el archivo y la base comparten equipo. Mantener copias cifradas verificadas en un destino separado para cubrir averías o pérdida del Mac.
- La raíz está cifrada con age. Tras custodiar el archivo cifrado y su identidad en almacenamiento fuera de línea, retirar la identidad del equipo que aloja el servicio. No copiar una clave privada raíz al servidor de destino.

## Pasar a otro servidor

1. Hacer una copia cifrada de la base y comprobar que el archivo de eventos está completo. Exportar las claves operativas **públicas**, el directorio firmado y el inventario de operadores. Preservar por un canal seguro las claves de invitaciones, OTP y servicio que deban seguir activas.
2. Crear un firmante en el destino. Firmar desde el equipo fuera de línea una revisión que incluya ambos firmantes públicos y conservar la misma raíz. Así los clientes ya instalados pueden verificar la transición.
3. Detener las escrituras locales y sincronizar las últimas revocaciones, los cupos y los eventos. Aplicar la [restauración en cuarentena](../authority/RECOVERY.md). Mantener un solo servidor autorizado para emitir.
4. Verificar el panel, el OTP, WebAuthn, las firmas y una activación sintética. Cambiar el conector del túnel al destino y verificar la API de dispositivos conservando los mismos dominios.
