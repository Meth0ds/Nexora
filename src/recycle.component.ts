import { Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { Icon } from "./ui";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { firstValueFrom } from "rxjs";
import { call, previewOnly } from "./api";
import { BookService, errorText } from "./book.service";
import { ConfirmComponent } from "./confirm.component";
import { LicensingService } from "./licensing.service";

interface Recycled {
  token: string;
  kind: "query" | "template";
  removed_at: string;
  name: string;
}
interface RecycleList {
  days: number;
  items: Recycled[];
}

@Component({
  selector: "nx-recycle",
  imports: [Icon, MatButtonModule, MatFormFieldModule, MatInputModule],
  styles: [
    `
      h4 {
        margin: 24px 0 12px;
        color: var(--navy);
        font: var(--mat-sys-title-small);
      }
      .empty {
        background: var(--surface-subtle);
        border-radius: var(--radius-surface);
        text-align: center;
        padding: 28px 16px;
        color: var(--muted);
      }
      .empty nx-icon,
      .row nx-icon {
        color: var(--teal);
        background: var(--nav-selected);
        border-radius: 50%;
        padding: 10px;
        box-sizing: content-box;
      }
      .empty h4 {
        margin: 8px 0 0;
      }
      .empty p {
        margin: 4px 0 0;
      }
      .row {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        border-bottom: 1px solid var(--line);
        padding: 12px 0;
      }
      .row div {
        flex: 1;
        overflow-wrap: anywhere;
        min-width: 120px;
      }
      small {
        display: block;
        color: var(--muted);
        margin-top: 5px;
      }
      mat-form-field {
        width: min(200px, 100%);
      }
      p {
        line-height: 1.55;
      }
    `,
  ],
  template: `
    @if (error()) {
      <p role="alert">{{ error() }}</p>
      <button mat-button [disabled]="busy()" (click)="load()">
        Actualizar papelera
      </button>
    }
    @if (message()) {
      <p role="status">{{ message() }}</p>
    }
    @if (list(); as page) {
      @for (item of page.items; track item.token) {
        <div class="row">
          <nx-icon [name]="item.kind === 'template' ? 'file' : 'search'" />
          <div>
            <strong>{{ item.name }}</strong
            ><small
              >{{ item.kind === "template" ? "Plantilla" : "Consulta" }} ·
              {{ date(item.removed_at) }}</small
            >
          </div>
          <button mat-button [disabled]="blocked()" (click)="update(item)">
            Recuperar
          </button>
        </div>
      } @empty {
        <div class="empty">
          <nx-icon name="check" />
          <h4>La papelera está vacía</h4>
          <p>No hay elementos pendientes de recuperar.</p>
        </div>
      }
      <h4>Conservación</h4>
      <div class="row">
        <mat-form-field appearance="outline" subscriptSizing="dynamic"
          ><mat-label>Días de conservación</mat-label>
          <input
            id="trash-retention"
            #days
            matInput
            type="number"
            min="1"
            max="365"
            required
            [disabled]="blocked()"
            [value]="page.days"
            (input)="retention.set(days.valueAsNumber)"
          />
        </mat-form-field>
        <button
          mat-stroked-button
          [disabled]="
            blocked() || !days.validity.valid || retention() === page.days
          "
          (click)="update()"
        >
          Guardar plazo
        </button>
      </div>
    }
  `,
})
export class RecycleComponent {
  private readonly store = inject(BookService);
  private readonly dialogs = inject(MatDialog);
  private readonly destroy = inject(DestroyRef);
  private readonly licensing = inject(LicensingService);
  readonly list = signal<RecycleList | null>(null);
  readonly busy = signal(false);
  readonly error = signal("");
  readonly message = signal("");
  readonly retention = signal(30);
  readonly blocked = computed(
    () =>
      this.busy() ||
      this.store.refreshRequired() ||
      this.licensing.readOnly() ||
      this.store.backupBlocked(),
  );
  readonly hasChanges = computed(
    () => !!this.list() && this.retention() !== this.list()?.days,
  );
  date(value: string) {
    return new Date(value).toLocaleDateString("es-ES");
  }
  constructor() {
    void this.load();
  }
  async load() {
    this.busy.set(true);
    this.error.set("");
    try {
      const result = previewOnly
        ? { days: 30, items: [] }
        : await call<RecycleList>("recycle_list");
      this.list.set(result);
      this.retention.set(result.days);
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
  async update(item?: Recycled) {
    if (this.blocked()) return;
    if (item && this.hasChanges()) {
      this.error.set("Guarda el nuevo plazo antes de recuperar elementos.");
      return;
    }
    if (
      !item &&
      this.retention() < (this.list()?.days ?? 0) &&
      !(await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            data: {
              title: "¿Acortar el plazo?",
              message:
                "Los elementos que superen el nuevo plazo dejarán de estar disponibles.",
              action: "Acortar plazo",
            },
          })
          .afterClosed(),
      ))
    )
      return;
    if (this.destroy.destroyed || this.blocked()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      await this.store.mutate(
        item
          ? {
              type: "recover_item",
              operation: crypto.randomUUID(),
              token: item.token,
            }
          : { type: "recycle_days", days: this.retention() },
      );
      this.message.set(item ? "Elemento recuperado." : "Plazo guardado.");
      await this.load();
    } catch (e) {
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
