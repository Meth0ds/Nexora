import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app.component";
import { environment } from "./environment";
import { CSP_NONCE } from "@angular/core";

if (environment.development && location.pathname === "/__tests/reports") {
  void Promise.all([
    import("./reportDocument"),
    import("./preview"),
    import("./report-data"),
  ]).then(([reports, fixtures, data]) =>
    Object.assign(window, {
      __reportTest: { ...reports, ...fixtures, ...data },
    }),
  );
} else {
  // Tauri assigns a fresh nonce to bundled style elements. Angular must reuse it
  // for component styles inserted at runtime (including lazy Material overlays).
  const nonce =
    document.querySelector<HTMLStyleElement>("#nexora-csp-anchor")?.nonce ||
    null;
  void bootstrapApplication(AppComponent, {
    providers: [{ provide: CSP_NONCE, useValue: nonce }],
  }).catch((error) => {
    console.error(error);
    const root = document.querySelector("nx-app");
    if (root) {
      root.replaceChildren();
      const title = document.createElement("h1");
      title.textContent = "No se ha podido abrir Nexora";
      const p = document.createElement("p");
      p.textContent =
        "Cierra la aplicación y vuelve a abrirla. Tu libro permanece guardado en este equipo.";
      root.append(title, p);
    }
  });
}
