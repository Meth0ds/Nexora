import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MovementImpactComponent } from "./movement-impact.component";
import type { EntryView } from "./types";

@Component({
  imports: [MatButtonModule, MatDialogModule, MovementImpactComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title class="dialog-heading" id="status-title">
      {{
        entry.voided
          ? "¿Recuperar este movimiento?"
          : "¿Anular este movimiento?"
      }}
    </h2>
    <mat-dialog-content
      tabindex="0"
      role="region"
      aria-label="Movimiento y efecto en el saldo"
    >
      <nx-movement-impact [movement]="entry" />
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button cdkFocusInitial [mat-dialog-close]="false">
        Cancelar
      </button>
      <button
        mat-flat-button
        [class.destructive]="!entry.voided"
        [mat-dialog-close]="true"
      >
        {{ entry.voided ? "Recuperar movimiento" : "Anular movimiento" }}
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: "./movement-status.component.scss",
})
export class MovementStatusComponent {
  readonly entry = inject<EntryView>(MAT_DIALOG_DATA);
}
