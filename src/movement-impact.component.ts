import {
  ChangeDetectionStrategy,
  Component,
  input,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { sign } from "./domain";
import { MovementSummaryComponent } from "./movement-summary.component";
import type { Entry } from "./types";
import { Icon } from "./ui";

@Component({
  selector: "nx-movement-impact",
  imports: [MovementSummaryComponent, MatButtonModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let entry = movement();
    @let longConcept = entry.concept.length > 60;
    @let increase = entry.voided ? sign(entry.kind) > 0 : sign(entry.kind) < 0;
    <nx-movement-summary
      id="status-summary"
      [class.compact]="longConcept && !expanded()"
      [entry]="entry"
      [previewEffect]="true"
    />
    @if (longConcept) {
      <button
        mat-button
        class="expand-concept"
        aria-controls="status-summary"
        [attr.aria-expanded]="expanded()"
        (click)="expanded.set(!expanded())"
      >
        {{ expanded() ? "Mostrar menos" : "Ver concepto completo" }}
      </button>
    }
    <p id="status-effect">
      <nx-icon [name]="increase ? 'up' : 'down'" />
      <span>
        <strong>El saldo {{ increase ? "aumentará" : "disminuirá" }}.</strong>
        {{
          entry.voided
            ? "El importe volverá a contar desde la fecha original."
            : "El importe dejará de contar desde esa fecha. El movimiento seguirá en el historial."
        }}
      </span>
    </p>
  `,
  styles: `
    :host {
      display: block;
    }
    nx-movement-summary {
      border-radius: var(--radius-surface);
      padding: 14px 16px;
      background: var(--surface-subtle);
    }
    p {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      margin: 16px 0 0;
      color: var(--muted);
      font: var(--mat-sys-body-medium);
    }
    strong {
      display: block;
      color: var(--text);
      margin-bottom: 4px;
    }
    nx-icon {
      color: var(--teal);
    }
  `,
})
export class MovementImpactComponent {
  readonly movement =
    input.required<
      Pick<Entry, "date" | "concept" | "kind" | "voided" | "cents">
    >();
  protected readonly expanded = signal(false);
  protected readonly sign = sign;
}
