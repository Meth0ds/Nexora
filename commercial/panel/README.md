# Nexora · Panel privado

Aplicación Vinext para un Site privado nuevo. El Worker obtiene la identidad de ChatGPT en cada petición, firma la solicitud y envía la operación a la autoridad. El navegador no recibe la clave de servicio.

Configurar AUTHORITY_URL como origen HTTPS de la API de administración y PANEL_KEY como secreto del Worker. Registrar exactamente el origen del Site en PANEL_ORIGIN de la autoridad. El identificador de usuario pertenece a este Site. El alta de operadores debe realizarla el responsable de infraestructura fuera de la aplicación.

El manifiesto no enlaza D1 ni R2. No hay un modo de demostración alojado ni operadores predeterminados. La prueba local en el directorio superior emplea una base efímera, un autenticador TOTP de prueba y una llave virtual. El acceso a los datos requiere una sesión OTP válida que la autoridad vincula a la identidad del operador. El Worker solo entrega el identificador de sesión mediante una cookie segura HttpOnly. Consulta la guía de acceso del directorio superior para configurar los factores.

Para compilar se usan los scripts de instalación y compilación del complemento Sites. Ejecutar también node_modules/.bin/tsc --noEmit. La compatibilidad de WebAuthn debe comprobarse en el dominio definitivo, dentro de una ventana de primer nivel.
