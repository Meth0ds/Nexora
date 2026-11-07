import { Component, inject } from "@angular/core";
import { MatDialogRef } from "@angular/material/dialog";
import { UI } from "./ui";
import { UpdaterService } from "./updater.service";

@Component({
  standalone: true,
  imports: UI,
  template: `<h2 mat-dialog-title>Acerca de Nexora</h2>
    <mat-dialog-content>
      <div class="about">
        <img src="/app-icon.png" alt="" />
        <div>
          <h3>Nexora {{ updater.currentVersion() }}</h3>
          <p>Control de cajas y tesorería</p>
        </div>
      </div>
      <p class="help">Tu libro se guarda localmente en este equipo.</p>
      <p class="help">Copyright © 2026 Nexora</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-flat-button (click)="ref.close()">Cerrar</button>
    </mat-dialog-actions>`,
})
export class AboutComponent {
  ref = inject(MatDialogRef<AboutComponent>);
  updater = inject(UpdaterService);
}
