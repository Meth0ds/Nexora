import { Component, inject } from "@angular/core";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { UI } from "./ui";
@Component({
  standalone: true,
  imports: UI,
  styles: [
    "h2{font-size:20px;color:var(--navy);letter-spacing:-.3px}p{font-size:14px;line-height:1.6;margin-bottom:0}mat-dialog-actions{padding:16px 24px;border-top:1px solid var(--line);gap:8px}",
  ],
  template: `<h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content
      ><p>{{ data.message }}</p></mat-dialog-content
    ><mat-dialog-actions align="end"
      ><button mat-button (click)="ref.close(false)">Cancelar</button
      ><button mat-flat-button (click)="ref.close(true)">
        {{ data.action || "Continuar" }}
      </button></mat-dialog-actions
    >`,
})
export class ConfirmComponent {
  data = inject<{ title: string; message: string; action?: string }>(
    MAT_DIALOG_DATA,
  );
  ref = inject(MatDialogRef<ConfirmComponent>);
}
