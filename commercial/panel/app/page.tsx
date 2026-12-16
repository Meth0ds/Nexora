import { env } from "cloudflare:workers";
import { KeyRound, ShieldCheck, Server, Monitor } from "lucide-react";
import { requireChatGPTUser } from "./chatgpt-auth";
import Access from "./access";
export const dynamic = "force-dynamic";
export default async function Page() {
  const user = await requireChatGPTUser("/");
  const config = env as unknown as {
    AUTHORITY_URL?: string;
    PANEL_KEY?: string;
  };
  if (config.AUTHORITY_URL && config.PANEL_KEY)
    return <Access name={user.displayName} subject={user.userId} />;
  return (
    <>
      <header>
        <div className="brand">
          <KeyRound /> Nexora <span>/ Licencias</span>
        </div>
        <div>{user.displayName}</div>
      </header>
      <main className="setup">
        <small>CONFIGURACIÓN INICIAL</small>
        <h1>Conecta el servicio de licencias</h1>
        <p>
          Tu panel es privado. Para emitir licencias y aprobar equipos, vincula
          el servidor de Nexora, configura tu aplicación de autenticación y
          registra una llave de acceso.
        </p>
        <section className="sheet">
          <article>
            <div className="line">
              <ShieldCheck />
              <b>Identidad de ChatGPT</b>
              <span className="badge active">Confirmada</span>
            </div>
            <p>Referencia para autorizar tu cuenta de operador</p>
            <code>{user.userId}</code>
          </article>
          <article>
            <div className="line">
              <Server />
              <b>Autoridad de licencias</b>
              <span className="badge pending">Pendiente</span>
            </div>
            <p>
              Configura el origen HTTPS y el secreto de servicio en los ajustes
              privados del Site. Esta página nunca solicita claves.
            </p>
          </article>
          <article>
            <div className="line">
              <Monitor />
              <b>Emisión y equipos</b>
              <span className="badge">Sin conexión</span>
            </div>
            <p>
              Al conectar la autoridad verás las licencias, las plazas
              disponibles, las solicitudes y el historial de cambios.
            </p>
          </article>
        </section>
        <a href="/">Comprobar conexión</a>
      </main>
    </>
  );
}
