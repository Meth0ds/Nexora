import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { DomSanitizer, type SafeResourceUrl, type SafeUrl } from "@angular/platform-browser";
import { call, currentBookSession, desktop } from "./api";
import { errorText } from "./book.service";
import { ErrorMessage } from "./ui";
import { ReportPreviewComponent } from "./report-preview.component";

interface Attachment { id: string; name: string; mime: string; size: number }
interface Preview { attachment: Attachment; blob: Blob; pdfUrl: SafeResourceUrl; imageUrl: SafeUrl }

@Component({
  selector: "nx-movement-attachments",
  imports: [MatButtonModule, MatProgressBarModule, ErrorMessage, ReportPreviewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./book-workflows.scss",
  styles: [`
    :host { max-inline-size: 100%; }
    img { display: block; max-inline-size: 100%; max-block-size: 45vh; object-fit: contain; }
    .attachment-preview { padding-block-start: 12px; }
    nx-report-preview { display: block; block-size: min(52vh, 500px); }
  `],
  template: `
    @if (desktop) {
      <section aria-labelledby="attachments-title">
        <h3 id="attachments-title">Comprobantes</h3>
        <nx-error [message]="error()" />
        @if (busy()) { <mat-progress-bar mode="indeterminate" aria-label="Procesando comprobante" /> }
        @if (loaded()) {
          <ul class="workflow-list">
            @for (item of items(); track item.id) {
              <li><span><strong>{{ item.name }}</strong><small>{{ size(item.size) }}</small></span>
                <div class="workflow-actions">
                  <button type="button" mat-button [disabled]="busy()" (click)="show(item)">Ver</button>
                  <button type="button" mat-button [disabled]="busy()" (click)="exportTarget.set(item)">Guardar copia</button>
                  @if (!blocked()) {
                    <button type="button" mat-button [disabled]="busy() || refreshPending()" (click)="removing.set(item)">Quitar</button>
                  }
                </div>
              </li>
            } @empty { <li>Aún no hay comprobantes.</li> }
          </ul>
        } @else if (!refreshPending()) {
          <button type="button" mat-button [disabled]="busy()" (click)="load()">Ver comprobantes</button>
        }
        @if (refreshPending()) {
          <button type="button" mat-stroked-button [disabled]="busy()" (click)="load()">Actualizar comprobantes</button>
        }
        @if (!blocked()) {
          <button type="button" mat-stroked-button [disabled]="busy() || refreshPending()" (click)="add()">Adjuntar PDF o imagen</button>
        }
        @if (removing(); as item) {
          <p>Se quitará «{{ item.name }}» del movimiento.</p>
          <button type="button" mat-button [disabled]="busy()" (click)="removing.set(null)">Cancelar</button>
          <button type="button" mat-flat-button [disabled]="busy() || blocked()" (click)="remove(item)">Quitar comprobante</button>
        }
        @if (exportTarget(); as item) {
          <p>«{{ item.name }}» se guardará fuera del libro. El archivo podrá abrirse sin la contraseña de Nexora.</p>
          <button type="button" mat-button [disabled]="busy()" (click)="exportTarget.set(null)">Cancelar</button>
          <button type="button" mat-flat-button [disabled]="busy()" (click)="saveCopy(item)">Elegir destino</button>
        }
        @if (preview(); as document) {
          <div class="attachment-preview workflow-reveal">
            <div class="workflow-heading"><strong>{{ document.attachment.name }}</strong>
              <button type="button" mat-button (click)="clearPreview()">Cerrar vista previa</button>
            </div>
            @if (document.attachment.mime === "application/pdf") {
              <nx-report-preview [blob]="document.blob" [systemUrl]="document.pdfUrl" [allowSystemPreview]="false" />
            } @else {
              <img [src]="document.imageUrl" [alt]="document.attachment.name" />
            }
          </div>
        }
      </section>
    }
  `,
})
export class MovementAttachmentsComponent {
  readonly entry = input.required<string>();
  readonly blocked = input(false);
  readonly desktop = desktop;
  readonly loaded = signal(false);
  readonly refreshPending = signal(false);
  readonly error = signal("");
  readonly busy = signal(false);
  readonly items = signal<Attachment[]>([]);
  readonly preview = signal<Preview | null>(null);
  readonly removing = signal<Attachment | null>(null);
  readonly exportTarget = signal<Attachment | null>(null);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroy = inject(DestroyRef);
  private url: string | null = null;
  private readonly session = currentBookSession();
  private pendingAdd: { path: string; operation: string } | null = null;
  private pendingRemoval: { id: string; operation: string } | null = null;

  constructor() {
    this.destroy.onDestroy(() => this.clearPreview());
    effect(() => {
      this.entry();
      this.items.set([]);
      this.loaded.set(false);
      this.refreshPending.set(false);
      this.exportTarget.set(null);
      this.removing.set(null);
      this.pendingAdd = null;
      this.pendingRemoval = null;
      this.clearPreview();
    });
  }

  private current(entry: string) {
    return !this.destroy.destroyed && this.entry() === entry && currentBookSession() === this.session;
  }

  private async run(task: (entry: string) => Promise<void>) {
    const entry = this.entry();
    if (this.busy() || !this.current(entry)) return;
    this.busy.set(true);
    this.error.set("");
    try { await task(entry); }
    catch (error) {
      if (this.current(entry)) this.error.set(this.refreshPending()
        ? "El cambio está guardado. Actualiza los comprobantes para continuar."
        : errorText(error));
    }
    finally { this.busy.set(false); }
  }

  size(bytes: number) {
    return new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(bytes / 1024) + " KiB";
  }

  private async refresh(entry: string) {
    const items = await call<Attachment[]>("movement_attachments", { entry });
    if (this.current(entry)) {
      this.items.set(items);
      this.loaded.set(true);
      this.refreshPending.set(false);
    }
  }

  load() { return this.run((entry) => this.refresh(entry)); }

  add() {
    if (this.refreshPending()) return;
    return this.run(async (entry) => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({ multiple: false, filters: [{ name: "PDF, PNG o JPEG", extensions: ["pdf", "png", "jpg", "jpeg"] }] });
      if (typeof path !== "string" || !this.current(entry) || this.blocked()) return;
      if (this.pendingAdd?.path !== path) this.pendingAdd = { path, operation: crypto.randomUUID() };
      await call("mutate", { action: { type: "add_attachment", entry, ...this.pendingAdd } });
      if (!this.current(entry)) return;
      this.pendingAdd = null;
      this.refreshPending.set(true);
      await this.refresh(entry);
    });
  }

  remove(item: Attachment) {
    if (this.refreshPending()) return;
    return this.run(async (entry) => {
      if (this.blocked()) return;
      if (this.pendingRemoval?.id !== item.id) this.pendingRemoval = { id: item.id, operation: crypto.randomUUID() };
      await call("mutate", { action: { type: "remove_attachment", ...this.pendingRemoval } });
      if (!this.current(entry)) return;
      this.pendingRemoval = null;
      this.refreshPending.set(true);
      this.items.update((items) => items.filter(({ id }) => id !== item.id));
      if (this.preview()?.attachment.id === item.id) this.clearPreview();
      this.removing.set(null);
      await this.refresh(entry);
    });
  }

  saveCopy(item: Attachment) {
    return this.run(async (entry) => {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extensions = item.mime === "application/pdf" ? ["pdf"] : item.mime === "image/png" ? ["png"] : ["jpg", "jpeg"];
      const filename = item.name.replace(/\.[^.]*$/, "") + "." + extensions[0];
      const path = await save({ defaultPath: filename, filters: [{ name: "Comprobante", extensions }] });
      if (!path || !this.current(entry)) return;
      await call("export_attachment", { id: item.id, path });
      this.exportTarget.set(null);
    });
  }

  show(item: Attachment) {
    return this.run(async (entry) => {
      const buffer = await call<ArrayBuffer>("attachment_bytes", { id: item.id });
      const bytes = new Uint8Array(buffer);
      try {
        if (!this.current(entry)) return;
        const blob = new Blob([bytes], { type: item.mime });
        this.clearPreview();
        const url = URL.createObjectURL(blob);
        this.url = url;
        this.preview.set({
          attachment: item, blob,
          pdfUrl: this.sanitizer.bypassSecurityTrustResourceUrl(url),
          imageUrl: this.sanitizer.bypassSecurityTrustUrl(url),
        });
      } finally { bytes.fill(0); }
    });
  }

  clearPreview() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.preview.set(null);
  }
}
