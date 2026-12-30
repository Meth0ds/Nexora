import { provideRouter, withHashLocation } from "@angular/router";
import { workspaceRoutes } from "./operations/routes";
import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app.component";
import { environment } from "./environment";
import { CSP_NONCE, inject, provideAppInitializer } from "@angular/core";
import { AppearanceService } from "./appearance.service";
import { listenToIcons } from "./icon-gestures";
import { bookCalendarProviders } from "./calendar";
import {
  MAT_DIALOG_DEFAULT_OPTIONS,
  MatDialogConfig,
} from "@angular/material/dialog";

if (!environment.openTestPage()) {
  listenToIcons();
  // Tauri assigns a fresh nonce to bundled style elements. Angular must reuse it
  // for component styles inserted at runtime (including lazy Material overlays).
  const nonce =
    document.querySelector<HTMLStyleElement>("#nexora-csp-anchor")?.nonce ||
    null;
  const root = document.querySelector("nx-app");
  const startupScreen = root?.firstElementChild?.cloneNode(true) as
    HTMLElement | undefined;
  void bootstrapApplication(AppComponent, {
    providers: [
      ...bookCalendarProviders,
      {
        provide: MAT_DIALOG_DEFAULT_OPTIONS,
        // Focus goes in at once. After the animation it could take the place of
        // a button that the person has already reached.
        useFactory: () =>
          Object.assign(new MatDialogConfig(), { delayFocusTrap: false }),
      },
      provideRouter(workspaceRoutes, withHashLocation()),
      { provide: CSP_NONCE, useValue: nonce },
      provideAppInitializer(() => {
        inject(AppearanceService);
      }),
    ],
  }).catch((error) => {
    console.error(error);
    const status = startupScreen?.querySelector(".boot-status");
    if (root && startupScreen && status) {
      status.setAttribute("role", "alert");
      status.textContent =
        "No se ha podido abrir Nexora. Cierra la aplicación y vuelve a abrirla.";
      startupScreen.querySelector(".boot-progress")?.remove();
      root.replaceChildren(startupScreen);
    }
  });
}
