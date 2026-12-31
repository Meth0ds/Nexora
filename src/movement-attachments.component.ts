import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatRippleModule } from "@angular/material/core";
import { MatDialog } from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { firstValueFrom } from "rxjs";
import { call, currentBookSession, desktop } from "./api";
import { errorText } from "./book.service";
import { ConfirmComponent } from "./confirm.component";
import {
  attachmentFormats,
  attachmentSize,
  type MovementAttachment,
} from "./movement-attachment";
import { MovementAttachmentPreviewComponent } from "./movement-attachment-preview.component";
import { AttachmentThumbnailComponent } from "./attachment-thumbnail.component";
import { ErrorMessage, Icon } from "./ui";

@Component({
  selector: "nx-movement-attachments",
  imports: [
    MatButtonModule,
    MatRippleModule,
    MatProgressBarModule,
    MatTooltipModule,
    AttachmentThumbnailComponent,
    ErrorMessage,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./movement-attachments.component.scss",
  template: `
    @if (desktop && (!blocked() || !loaded() || items().length || error())) {
      <section class="attachments" aria-labelledby="attachments-title">
        <header class="attachments-heading">
          <h3 id="attachments-title">Comprobantes</h3>
          @if (!blocked()) {
            <button
              type="button"
              mat-button
              disabledInteractive
              aria-label="Adjuntar PDF o imagen"
              [disabled]="busy() || refreshPending()"
              (click)="add()"
            >
              <nx-icon class="lead" name="plus" /> Adjuntar
            </button>
          }
        </header>
        @if (busy()) {
          <mat-progress-bar
            mode="indeterminate"
            aria-label="Procesando comprobantes"
          />
        }
        @if (error(); as message) {
          <nx-error
            [heading]="
              refreshPending()
                ? 'Falta actualizar la lista'
                : loaded()
                  ? 'No se completó la operación'
                  : 'No se pudieron cargar los comprobantes'
            "
            [message]="message"
          >
            @if (refreshPending() || !loaded()) {
              <button error-actions type="button" mat-button (click)="load()">
                {{
                  refreshPending()
                    ? "Actualizar comprobantes"
                    : "Reintentar carga"
                }}
              </button>
            }
          </nx-error>
        }
        @if (items().length) {
          <ul class="attachment-list" role="list">
            @for (item of items(); track item.id) {
              <li class="attachment-row">
                <button
                  #openAttachment
                  type="button"
                  matRipple
                  class="attachment-open"
                  [attr.aria-label]="'Ver comprobante ' + item.name"
                  [attr.aria-describedby]="'attachment-format-' + item.id"
                  (click)="show(item, openAttachment)"
                >
                  <nx-attachment-thumbnail [item]="item" />
                  <span class="attachment-info">
                    <strong [title]="item.name">{{ item.name }}</strong>
                    <small [id]="'attachment-format-' + item.id"
                      >{{ formats[item.mime].label }} ·
                      {{ size(item.size) }}</small
                    >
                  </span>
                </button>
                @if (!blocked()) {
                  <button
                    type="button"
                    mat-icon-button
                    class="attachment-remove"
                    disabledInteractive
                    [disabled]="busy() || refreshPending()"
                    [attr.aria-label]="'Quitar comprobante ' + item.name"
                    matTooltip="Quitar comprobante"
                    (click)="remove(item)"
                  >
                    <nx-icon name="close" />
                  </button>
                }
              </li>
            }
          </ul>
        } @else if (loaded() && !refreshPending()) {
          <p class="attachment-empty">Sin comprobantes</p>
        }
      </section>
    }
  `,
})
export class MovementAttachmentsComponent {
  readonly entry = input.required<string>();
  readonly blocked = input(false);
  protected readonly desktop = desktop;
  protected readonly loaded = signal(false);
  protected readonly refreshPending = signal(false);
  protected readonly error = signal("");
  protected readonly busy = signal(false);
  protected readonly items = signal<MovementAttachment[]>([]);
  protected readonly formats = attachmentFormats;
  protected readonly size = attachmentSize;
  private readonly dialogs = inject(MatDialog);
  private readonly destroy = inject(DestroyRef);
  private readonly session = currentBookSession();
  private pendingAdd: { path: string; operation: string } | null = null;
  private pendingRemoval: { id: string; operation: string } | null = null;

  constructor() {
    effect(() => {
      this.entry();
      untracked(() => {
        this.items.set([]);
        this.loaded.set(false);
        this.refreshPending.set(false);
        this.busy.set(false);
        this.pendingAdd = null;
        this.pendingRemoval = null;
        if (this.desktop) void this.load();
      });
    });
  }

  private current(entry: string) {
    return (
      !this.destroy.destroyed &&
      this.entry() === entry &&
      currentBookSession() === this.session
    );
  }

  private async run(task: (entry: string) => Promise<void>) {
    const entry = this.entry();
    if (this.busy() || !this.current(entry)) return;
    this.busy.set(true);
    this.error.set("");
    try {
      await task(entry);
    } catch (error) {
      if (this.current(entry)) {
        this.error.set(
          this.refreshPending()
            ? "El cambio está guardado. Actualiza los comprobantes para continuar."
            : errorText(error),
        );
      }
    } finally {
      if (this.current(entry)) this.busy.set(false);
    }
  }

  private async refresh(entry: string) {
    const items = await call<MovementAttachment[]>("movement_attachments", {
      entry,
    });
    if (this.current(entry)) {
      this.items.set(items);
      this.loaded.set(true);
      this.refreshPending.set(false);
    }
  }

  protected load() {
    return this.run((entry) => this.refresh(entry));
  }

  protected add() {
    if (this.blocked() || this.refreshPending()) return;
    return this.run(async (entry) => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      if (!this.current(entry) || this.blocked()) return;
      const path = await open({
        multiple: false,
        filters: [
          {
            name: "PDF, PNG o JPEG",
            extensions: ["pdf", "png", "jpg", "jpeg"],
          },
        ],
      });
      if (typeof path !== "string" || !this.current(entry) || this.blocked())
        return;
      if (this.pendingAdd?.path !== path)
        this.pendingAdd = { path, operation: crypto.randomUUID() };
      await call("mutate", {
        action: { type: "add_attachment", entry, ...this.pendingAdd },
      });
      if (!this.current(entry)) return;
      this.pendingAdd = null;
      this.refreshPending.set(true);
      await this.refresh(entry);
    });
  }

  protected remove(item: MovementAttachment) {
    if (this.blocked() || this.refreshPending()) return;
    return this.run(async (entry) => {
      const confirmed = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            width: "440px",
            maxWidth: "calc(100vw - 24px)",
            data: {
              title: "Quitar comprobante",
              message: "El movimiento y su importe se conservarán.",
              details: [{ label: "Archivo que se quitará", value: item.name }],
              destructive: true,
              action: "Quitar comprobante",
            },
          })
          .afterClosed(),
      );
      if (!confirmed || !this.current(entry) || this.blocked()) return;
      if (this.pendingRemoval?.id !== item.id)
        this.pendingRemoval = { id: item.id, operation: crypto.randomUUID() };
      await call("mutate", {
        action: { type: "remove_attachment", ...this.pendingRemoval },
      });
      if (!this.current(entry)) return;
      this.pendingRemoval = null;
      this.refreshPending.set(true);
      this.items.update((items) => items.filter(({ id }) => id !== item.id));
      await this.refresh(entry);
    });
  }

  protected show(item: MovementAttachment, trigger: HTMLButtonElement) {
    const entry = this.entry();
    if (
      !this.current(entry) ||
      this.dialogs.getDialogById("movement-attachment-preview")
    )
      return;
    const viewer = this.dialogs.open(MovementAttachmentPreviewComponent, {
      id: "movement-attachment-preview",
      data: item,
      width: "860px",
      height: "min(760px, calc(100dvh - 24px))",
      maxWidth: "calc(100vw - 24px)",
      maxHeight: "calc(100dvh - 24px)",
      autoFocus: "first-heading",
      delayFocusTrap: false,
      restoreFocus: false,
    });
    viewer.afterClosed().subscribe(() => {
      if (this.current(entry) && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    });
  }
}
