import { ChangeDetectionStrategy, Component, ElementRef, TemplateRef, computed, inject, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog, MatDialogModule } from "@angular/material/dialog";
import { LicenseComponent } from "./license.component";
import { LicensingService } from "./licensing.service";

@Component({
  selector: "nx-license-write-notice",
  imports: [MatButtonModule, MatDialogModule, LicenseComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.visible]": "visible()" },
  template: `
    @if (visible()) {
      <div class="notice">
        <p role="status">El libro está en solo lectura. Comprueba la licencia para guardar.</p>
        <button mat-button type="button" (click)="manage(license)">Gestionar licencia</button>
      </div>
    }
    <ng-template #license>
      <h2 mat-dialog-title>Licencia de Nexora</h2>
      <mat-dialog-content><nx-license /></mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Volver</button>
      </mat-dialog-actions>
    </ng-template>
  `,
  styles: `
    :host { display: none; }
    :host(.visible) { display: block; }
    .notice {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 4px 12px;
      padding: 8px 12px;
      margin-block: 0 12px;
      border: 1px solid var(--warning-border);
      border-radius: 12px;
      background: var(--warning-surface);
      color: var(--warning-text);
    }
    p { margin: 0; }
  `,
})
export class LicenseWriteNoticeComponent {
  private readonly licensing = inject(LicensingService);
  private readonly managing = signal(false);
  readonly visible = computed(() => this.licensing.readOnly() || this.managing());
  private readonly dialogs = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  manage(content: TemplateRef<unknown>) {
    if (this.managing() || !this.licensing.readOnly()) return;
    this.managing.set(true);
    this.dialogs.open(content, {
      ariaLabel: "Licencia de Nexora",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      width: "520px",
      maxWidth: "calc(100vw - 32px)",
    }).afterClosed().subscribe(() => {
      this.managing.set(false);
      if (!this.licensing.readOnly()) {
        const editor = this.host.nativeElement.closest("mat-dialog-container");
        (editor?.querySelector<HTMLElement>("[data-license-resume]:not(:disabled)") ??
          editor?.querySelector<HTMLElement>("h2[tabindex='-1']"))?.focus();
      }
    });
  }
}
