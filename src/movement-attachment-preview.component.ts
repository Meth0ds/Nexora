import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
  MatDialogState,
} from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MovementFeedback } from "./movement-feedback";
import { MatTooltipModule } from "@angular/material/tooltip";
import { firstValueFrom } from "rxjs";
import { call, currentBookSession } from "./api";
import { errorText } from "./book.service";
import { ConfirmComponent } from "./confirm.component";
import {
  attachmentFormats,
  attachmentSize,
  type MovementAttachment,
} from "./movement-attachment";
import { ReportPreviewComponent } from "./report-preview.component";
import { ErrorMessage, Icon } from "./ui";

@Component({
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatProgressBarModule,
    MatTooltipModule,
    ReportPreviewComponent,
    ErrorMessage,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./movement-attachment-preview.component.scss",
  template: `
    <header class="preview-header">
      <div>
        <h2 #title mat-dialog-title tabindex="-1">{{ item.name }}</h2>
        <p>{{ format.label }} · {{ size }}</p>
      </div>
      <button
        mat-icon-button
        mat-dialog-close
        type="button"
        aria-label="Volver al movimiento"
        matTooltip="Volver al movimiento"
      >
        <nx-icon name="close" />
      </button>
    </header>
    <mat-dialog-content class="preview-content">
      @if (loading()) {
        <div class="preview-message">
          <p role="status">Abriendo comprobante…</p>
          <mat-progress-bar
            mode="indeterminate"
            aria-label="Abriendo comprobante"
          />
        </div>
      } @else if (loadError()) {
        <div class="preview-message">
          <nx-error
            heading="No se pudo abrir el comprobante"
            [message]="loadError()"
          >
            <button
              error-actions
              mat-button
              type="button"
              (click)="title.focus(); load()"
            >
              Reintentar vista previa
            </button>
          </nx-error>
        </div>
      } @else if (imageError()) {
        <div class="preview-message" role="status">
          La imagen no se pudo mostrar. Puedes guardar una copia para revisarla.
        </div>
      } @else if (pdf(); as document) {
        <nx-report-preview
          [blob]="document"
          [allowSystemPreview]="false"
          label="Vista previa del comprobante PDF"
        />
      } @else if (imageUrl(); as url) {
        <div
          class="preview-image"
          [class.original-size]="originalSize()"
          tabindex="0"
          role="group"
          aria-label="Imagen del comprobante"
        >
          <img [src]="url" [alt]="item.name" (error)="imageError.set(true)" />
        </div>
      }
    </mat-dialog-content>
    @if (saveError()) {
      <nx-error
        class="preview-save-error"
        heading="No se pudo guardar la copia"
        [message]="saveError()"
      />
    }
    <mat-dialog-actions class="preview-actions">
      @if (imageUrl() && !imageError()) {
        <button
          mat-button
          type="button"
          (click)="originalSize.set(!originalSize())"
        >
          {{ originalSize() ? "Ajustar a la ventana" : "Tamaño original" }}
        </button>
      }
      <button
        mat-flat-button
        type="button"
        class="save-copy"
        disabledInteractive
        [disabled]="saving()"
        (click)="saveCopy()"
      >
        {{ saving() ? "Guardando copia…" : "Guardar copia" }}
      </button>
    </mat-dialog-actions>
  `,
})
export class MovementAttachmentPreviewComponent {
  private readonly ref = inject(
    MatDialogRef<MovementAttachmentPreviewComponent>,
  );
  private readonly dialogs = inject(MatDialog);
  private readonly feedback = inject(MovementFeedback);
  private readonly destroy = inject(DestroyRef);
  private readonly session = currentBookSession();
  protected readonly item = inject<MovementAttachment>(MAT_DIALOG_DATA);
  protected readonly format = attachmentFormats[this.item.mime];
  protected readonly size = attachmentSize(this.item.size);
  protected readonly loading = signal(false);
  protected readonly loadError = signal("");
  protected readonly pdf = signal<Blob | null>(null);
  protected readonly imageUrl = signal("");
  protected readonly imageError = signal(false);
  protected readonly originalSize = signal(false);
  protected readonly saving = signal(false);
  protected readonly saveError = signal("");

  constructor() {
    this.destroy.onDestroy(() => {
      const url = this.imageUrl();
      if (url) URL.revokeObjectURL(url);
    });
    void this.load();
  }

  private current() {
    return (
      !this.destroy.destroyed &&
      this.ref.getState() === MatDialogState.OPEN &&
      currentBookSession() === this.session
    );
  }

  protected async load() {
    if (this.loading() || !this.current()) return;
    this.loading.set(true);
    this.loadError.set("");
    try {
      const buffer = await call<ArrayBuffer>("attachment_bytes", {
        id: this.item.id,
      });
      const bytes = new Uint8Array(buffer);
      try {
        if (!this.current()) return;
        const blob = new Blob([bytes], { type: this.item.mime });
        if (this.item.mime === "application/pdf") this.pdf.set(blob);
        else this.imageUrl.set(URL.createObjectURL(blob));
      } finally {
        bytes.fill(0);
      }
    } catch (error) {
      if (this.current()) this.loadError.set(errorText(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected async saveCopy() {
    if (this.saving() || !this.current()) return;
    this.saving.set(true);
    this.saveError.set("");
    try {
      const confirmed = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            width: "440px",
            maxWidth: "calc(100vw - 24px)",
            data: {
              title: "Guardar copia del comprobante",
              message:
                "La copia se guardará fuera del libro y se podrá abrir sin la contraseña de Nexora.",
              details: [{ label: "Archivo", value: this.item.name }],
              action: "Elegir destino",
            },
          })
          .afterClosed(),
      );
      if (!confirmed || !this.current()) return;
      const { save } = await import("@tauri-apps/plugin-dialog");
      if (!this.current()) return;
      const { extensions, label } = this.format;
      const extension = this.item.name.split(".").at(-1)?.toLowerCase();
      const filename =
        extension && extensions.includes(extension)
          ? this.item.name
          : this.item.name.replace(/\.[^.]*$/, "") + "." + extensions[0];
      const path = await save({
        defaultPath: filename,
        filters: [{ name: label, extensions }],
      });
      if (!path || !this.current()) return;
      await call("export_attachment", { id: this.item.id, path });
      if (this.current())
        this.feedback.success("Copia del comprobante guardada", "Cerrar", 4000);
    } catch (error) {
      if (this.current()) this.saveError.set(errorText(error));
    } finally {
      this.saving.set(false);
    }
  }
}
