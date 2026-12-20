import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";

export interface Confirmation {
  title: string;
  message: string;
  action?: string;
  destructive?: boolean;
  details?: { label: string; value: string }[];
}

@Component({
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule],
  styleUrl: "./confirm.component.scss",
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content>
      @if (data.details; as details) {
        <dl>
          @for (detail of details; track detail.label) {
            <div>
              <dt>{{ detail.label }}</dt>
              <dd>{{ detail.value }}</dd>
            </div>
          }
        </dl>
      }
      <p>{{ data.message }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button
        mat-button
        type="button"
        cdkFocusInitial
        [mat-dialog-close]="false"
      >
        Cancelar
      </button>
      <button
        mat-flat-button
        type="button"
        [class.destructive]="data.destructive"
        [mat-dialog-close]="true"
      >
        {{ data.action || "Continuar" }}
      </button>
    </mat-dialog-actions>
  `,
})
export class ConfirmComponent {
  readonly data = inject<Confirmation>(MAT_DIALOG_DATA);
}
