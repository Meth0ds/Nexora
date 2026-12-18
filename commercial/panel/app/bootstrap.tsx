import { Card } from "./material";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import Access from "./access";
import { Action } from "./material";

function Recovery({ identity = false }: { identity?: boolean }) {
  return (
    <main className="gate">
      <Card className="sheet" role="alert">
        <h1>
          {identity ? "Acceso no disponible" : "No se pudo mostrar el panel"}
        </h1>
        <p>
          {identity
            ? "Comprueba tu sesión de Cloudflare Access y vuelve a entrar."
            : "Vuelve a entrar y revisa Mis cambios antes de repetir una operación."}
        </p>
        <Action onClick={() => location.reload()}>Volver a entrar</Action>
      </Card>
    </main>
  );
}
class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <Recovery /> : this.props.children;
  }
}
const root = createRoot(document.getElementById("panel")!);
async function start() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch("/identity", {
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) throw Error();
    const user = (await response.json()) as { email: string; subject: string };
    if (!user?.email || !user.subject) throw Error();
    root.render(
      <Boundary>
        <Access name={user.email} subject={user.subject} />
      </Boundary>,
    );
  } catch {
    root.render(<Recovery identity />);
  } finally {
    clearTimeout(timer);
  }
}
void start();
