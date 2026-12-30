import {
  MatExpansionPanel,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
} from "@angular/material/expansion";
import { errorDetail, plainError } from "./plain-error";
import { iconParts } from "./icon-parts";
import {
  Component,
  ChangeDetectionStrategy,
  computed,
  input,
  linkedSignal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
@Component({
  selector: "nx-icon",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[attr.data-icon]": "name()" },
  template:
    '<svg viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">@for (part of parts(); track $index) {<path [attr.class]="\'p\' + $index" [attr.d]="part"/>}</svg>',
  styles: [
    ":host{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0;vertical-align:middle;line-height:0}svg{display:block;width:100%;height:100%}",
  ],
})
export class Icon {
  name = input("book");
  /** Pieces that _icon-gestures.scss can move on their own. */
  protected readonly parts = computed(() => iconParts(this.name()));
}

@Component({
  selector: "nx-error",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Icon,
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatButtonModule,
  ],
  styleUrl: "./error-message.component.scss",
  template: `@if (message()) {
    <div class="error-message" role="alert">
      <strong><nx-icon name="error" />{{ heading() }}</strong>
      <span class="error-description">{{ description() }}</span>
      <div class="actions"><ng-content select="[error-actions]" /></div>
      @if (detail()) {
        @defer (on immediate) {
          <mat-expansion-panel class="nx-disclosure technical-error">
            <mat-expansion-panel-header>
              <mat-panel-title>Detalles del error</mat-panel-title>
            </mat-expansion-panel-header>
            <pre tabindex="0" role="region" aria-label="Mensaje técnico">{{
              detail()
            }}</pre>
            <button
              mat-button
              type="button"
              disabledInteractive
              [disabled]="copyState().phase === 'copying'"
              (click)="copy()"
            >
              {{
                copyState().phase === "copying"
                  ? "Copiando…"
                  : "Copiar detalles"
              }}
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
          <pre class="error-description">{{ detail() }}</pre>
        }
      }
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
  private readonly explained = computed(() => {
    const message = this.message();
    const plain = plainError(message);
    if (message.length > 260 && plain === message)
      return {
        description:
          "Abre los detalles si necesitas el mensaje completo para pedir ayuda.",
        detail: message,
      };
    return { description: plain, detail: errorDetail(plain) };
  });
  readonly description = computed(() => this.explained().description);
  readonly detail = computed(() => this.explained().detail);
  async copy() {
    const message = this.detail();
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
