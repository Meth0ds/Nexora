import {
  MatExpansionPanel,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
} from "@angular/material/expansion";
import { iconPaths } from "./material-icons";
import {
  Component,
  ChangeDetectionStrategy,
  input,
  linkedSignal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
const paths = iconPaths;
@Component({
  selector: "nx-icon",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<svg viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path [attr.d]="path()"/></svg>',
  styles: [
    ":host{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0;vertical-align:middle;line-height:0}svg{display:block;width:100%;height:100%}",
  ],
})
export class Icon {
  name = input("book");
  path = () => paths[this.name()] ?? paths["book"];
}

@Component({
  selector: "nx-error",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatButtonModule,
  ],
  styles: [
    ":host{display:block}.error-description{font-size:13px;margin:0;line-height:1.5}.technical-error{margin-top:6px;font-size:12px}.technical-error mat-panel-title{color:var(--danger-text)}.technical-error pre,pre.error-description{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;font:12px/1.6 Roboto, sans-serif;background:var(--surface);color:var(--text);border:1px solid var(--danger-border);padding:12px;border-radius:6px}",
  ],
  template: `@if (message()) {
    <div class="error-message" role="alert">
      <strong>{{ heading() }}</strong>
      @if (technical()) {
        <p class="error-description">
          Se ha producido un problema. Puedes volver a intentarlo. Si continúa,
          copia los detalles para revisar la incidencia.
        </p>
        @defer (on immediate) {
          <mat-expansion-panel class="nx-disclosure technical-error">
            <mat-expansion-panel-header>
              <mat-panel-title>Detalles del error</mat-panel-title>
            </mat-expansion-panel-header>
            <pre>{{ message() }}</pre>
            <button
              mat-button
              type="button"
              disabledInteractive
              [disabled]="copyState().phase === 'copying'"
              (click)="copy()"
            >
              Copiar detalles
            </button>
            <p class="error-description" role="status">
              @switch (copyState().phase) {
                @case ("copied") {
                  Detalles copiados.
                }
                @case ("failed") {
                  No se pudieron copiar los detalles. Puedes seleccionar el
                  texto y copiarlo manualmente.
                }
              }
            </p>
          </mat-expansion-panel>
        } @error {
          <pre class="error-description">{{ message() }}</pre>
        }
      } @else {
        <span class="error-description">{{ message() }}</span>
      }
      <ng-content select="[error-actions]" />
    </div>
  }`,
})
export class ErrorMessage {
  heading = input("No se ha completado la operación");
  message = input("");
  copyState = linkedSignal({
    source: this.message,
    computation: () => ({
      phase: "idle" as "idle" | "copying" | "copied" | "failed",
    }),
  });
  technical = () =>
    this.message().length > 260 ||
    /RuntimeError|WebAssembly|stack trace|Content Security|SQLITE_|\bat .+\(.*:\d+/i.test(
      this.message(),
    );
  async copy() {
    const message = this.message();
    if (!message || this.copyState().phase === "copying") return;
    const pending = { phase: "copying" as const };
    this.copyState.set(pending);
    try {
      await navigator.clipboard.writeText(message);
      if (this.copyState() === pending) this.copyState.set({ phase: "copied" });
    } catch {
      if (this.copyState() === pending) this.copyState.set({ phase: "failed" });
    }
  }
}
