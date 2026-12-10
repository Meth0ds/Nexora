import { MatButtonModule } from "@angular/material/button";
import { Component, inject } from "@angular/core";
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
@Component({
  standalone: true,
  imports: [MatButtonModule, MatDialogModule],
  styles: [
    "h2{font-size:20px;color:var(--navy);letter-spacing:-.3px}p{font-size:14px;line-height:1.6;margin-bottom:0;overflow-wrap:anywhere}mat-dialog-actions{padding:16px 24px;border-top:1px solid var(--line);gap:8px}mat-dialog-actions button{max-inline-size:100%;white-space:normal}",
    "dl{display:grid;gap:8px;padding:12px;margin:0 0 12px;background:var(--surface-subtle);border:1px solid var(--line);border-radius:var(--radius-control)}dt{font-size:12px;color:var(--muted)}dd{margin:0;font-weight:600;overflow-wrap:anywhere}",
  ],
  template: `<h2 mat-dialog-title>{{ data.title }}</h2>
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
      <p>{{ data.message }}</p></mat-dialog-content
    ><mat-dialog-actions align="end"
      ><button mat-button cdkFocusInitial (click)="ref.close(false)">
        Cancelar</button
      ><button mat-flat-button (click)="ref.close(true)">
        {{ data.action || "Continuar" }}
      </button></mat-dialog-actions
    >`,
})
export class ConfirmComponent {
  data = inject<{
    title: string;
    message: string;
    action?: string;
    details?: { label: string; value: string }[];
  }>(MAT_DIALOG_DATA);
  ref = inject(MatDialogRef<ConfirmComponent>);
}
