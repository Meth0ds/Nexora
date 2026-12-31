import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { MatInputModule } from "@angular/material/input";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { Icon } from "./ui";
import { normalizeSearch } from "./search-text";
import type { SettingsBoxes } from "./settings-boxes";
import type { CashBox } from "./types";

@Component({
  selector: "nx-settings-box-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatExpansionModule,
    MatButtonModule,
    MatSlideToggleModule,
    MatSelectModule,
    MatInputModule,
    MatFormFieldModule,
    Icon,
  ],
  template: `
    @let model = editor();
    <form
      aria-label="Añadir una caja"
      class="create"
      (submit)="$event.preventDefault(); submitBox()"
    >
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <mat-label>Nueva caja</mat-label>
        <input
          matInput
          id="box-new"
          [formControl]="model.newBox"
          [readOnly]="blocked()"
          (keydown)="submitOnEnter($event)"
          maxlength="100"
          placeholder="Ej. Mostrador principal"
        />
      </mat-form-field>
      <button
        mat-flat-button
        type="submit"
        [disabled]="blocked() || !model.newBox.value.trim()"
      >
        <nx-icon class="lead" name="plus" /> Añadir caja
      </button>
    </form>
    <div class="filters">
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <nx-icon matPrefix name="search" /><mat-label>Buscar cajas</mat-label>
        <input
          matInput
          type="search"
          id="box-search"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
        />
      </mat-form-field>
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <mat-label>Estado</mat-label>
        <mat-select
          id="box-filter"
          [value]="filter()"
          (selectionChange)="filter.set($event.value)"
        >
          <mat-option value="all">Todas</mat-option
          ><mat-option value="active">Activas</mat-option
          ><mat-option value="inactive">Inactivas</mat-option
          ><mat-option value="edited">Sin guardar</mat-option>
        </mat-select></mat-form-field
      >
    </div>
    <p class="count" role="status">
      {{ visible().length }} de {{ model.boxes().length }} cajas
    </p>
    <mat-accordion multi>
      @for (box of visible(); track box.id) {
        @let saved = model.savedBox(box.id)!;
        <mat-expansion-panel class="nx-disclosure">
          <mat-expansion-panel-header>
            <mat-panel-title
              ><nx-icon name="dashboard" /><span [title]="saved.name">{{
                saved.name
              }}</span></mat-panel-title
            >
            <mat-panel-description [class.active]="saved.active">{{
              model.matchesSaved(box)
                ? saved.active
                  ? "Activa"
                  : "Inactiva"
                : "Sin guardar"
            }}</mat-panel-description>
          </mat-expansion-panel-header>
          <form
            class="box-row"
            [attr.aria-label]="'Editar ' + saved.name"
            (submit)="$event.preventDefault(); submitBox(box.id)"
          >
            <mat-form-field appearance="outline" subscriptSizing="dynamic"
              ><mat-label>Nombre de la caja</mat-label>
              <input
                matInput
                required
                [value]="box.name"
                [readOnly]="blocked()"
                (input)="
                  model.updateBox(box.id, { name: $any($event.target).value })
                "
                (keydown)="submitOnEnter($event)"
                maxlength="100"
              />
            </mat-form-field>
            <div class="actions">
              <mat-slide-toggle
                [checked]="box.active"
                [disabled]="blocked() || model.lastActive(box)"
                (change)="model.updateBox(box.id, { active: $event.checked })"
                >Activa</mat-slide-toggle
              >
              @if (!model.matchesSaved(box)) {
                <button
                  mat-button
                  type="button"
                  [disabled]="blocked()"
                  (click)="model.updateBox(box.id, saved)"
                >
                  Descartar
                </button>
              }
              <button
                mat-flat-button
                type="submit"
                [disabled]="blocked() || !model.canSaveBox(box)"
              >
                Guardar
              </button>
            </div>
            @if (model.lastActive(box)) {
              <p>Activa y guarda otra caja antes de desactivar esta.</p>
            } @else if (saved.active && !box.active) {
              <p>
                Al guardar, dejará de estar disponible para nuevos registros. Su
                historial se conserva.
              </p>
            }
          </form>
        </mat-expansion-panel>
      } @empty {
        <p>No hay cajas que coincidan.</p>
        <button mat-button (click)="filter.set('all'); query.set('')">
          Ver todas las cajas
        </button>
      }
    </mat-accordion>
  `,
  styles: `
    :host {
      display: block;
      container-type: inline-size;
    }
    .create,
    .filters,
    .actions {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .create {
      background: var(--surface-subtle);
      border-radius: var(--radius-surface);
      padding: 18px;
      margin-bottom: 24px;
    }
    mat-form-field {
      min-width: 0;
      flex: 1 1 190px;
    }
    .filters mat-form-field:last-child {
      flex: 0 1 170px;
    }
    .count,
    p {
      color: var(--muted);
      font: var(--mat-sys-body-small);
    }
    .count {
      margin: 14px 0 8px;
    }
    mat-accordion .mat-expansion-panel.nx-disclosure {
      margin: 8px 0;
      border-radius: var(--radius-surface);
    }
    mat-panel-title {
      min-width: 0;
    }
    mat-panel-title span {
      text-overflow: ellipsis;
      white-space: nowrap;
      overflow: hidden;
    }
    mat-panel-title nx-icon {
      flex: none;
    }
    button nx-icon {
      color: inherit;
    }
    mat-panel-title {
      color: var(--navy);
      gap: 10px;
    }
    mat-panel-description {
      flex: 0 0 auto;
      color: var(--muted);
      font: var(--mat-sys-label-medium);
    }
    .active,
    nx-icon {
      color: var(--teal);
    }
    nx-icon[matPrefix] {
      margin-inline: 12px 8px;
    }
    .box-row {
      display: grid;
      gap: 12px;
      padding-top: 12px;
    }
    .actions {
      justify-content: flex-end;
      gap: 6px;
    }
    mat-slide-toggle {
      margin-inline-end: auto;
    }
    @container (max-width:440px) {
      .filters mat-form-field:last-child {
        flex: 1 1 100%;
      }
      .create {
        padding: 14px;
      }
      .create button {
        width: 100%;
      }
      mat-panel-title nx-icon {
        display: none;
      }
      .actions mat-slide-toggle {
        width: 100%;
      }
    }
  `,
})
export class BoxListComponent {
  readonly editor = input.required<SettingsBoxes>();
  readonly blocked = input(false);
  readonly save = output<CashBox>();
  readonly query = signal("");
  readonly filter = signal("all");
  // Implicit submission can still see the previous disabled state of the
  // submit button when the name was just typed or pasted.
  submitOnEnter(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (
      !event.repeat &&
      !this.blocked() &&
      event.target instanceof HTMLInputElement
    )
      event.target.form?.requestSubmit();
  }

  submitBox(id?: string) {
    const model = this.editor();
    const box = id
      ? model.boxes().find((item) => item.id === id)
      : { id: "", name: model.newBox.value, active: true };
    if (box && !this.blocked() && model.canSaveBox(box)) this.save.emit(box);
  }

  readonly visible = computed(() => {
    const term = normalizeSearch(this.query().trim()),
      model = this.editor();
    return model.boxes().filter((box) => {
      const saved = model.savedBox(box.id)!;
      const filter = this.filter();
      return (
        normalizeSearch(saved.name).includes(term) &&
        (filter === "all" ||
          (filter === "edited"
            ? !model.matchesSaved(box)
            : saved.active === (filter === "active")))
      );
    });
  });
}
