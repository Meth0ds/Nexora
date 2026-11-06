import { Component, inject } from "@angular/core";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { UI } from "./ui";
@Component({
  standalone: true,
  imports: UI,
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
