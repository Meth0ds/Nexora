import { normalizeSearch } from "./search-text";
import {
  Component,
  computed,
  inject,
  signal,
  ChangeDetectorRef,
} from "@angular/core";
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatInputModule } from "@angular/material/input";
import { MatButtonModule } from "@angular/material/button";
import { Icon } from "./ui";
import { actions, reportChoices } from "./operations/navigation";

export interface BookCommand {
  id: string;
  title: string;
  keys?: string;
  enabled: () => boolean;
  run: () => unknown;
}

const groups = [
  {
    title: "Uso diario",
    ids: ["collection", "expense", "search", "cash", "close"],
  },
  {
    title: "Libro",
    ids: ["overview", "ledger", "days", "documents", "tasks", "queries"],
  },
  { title: "Informes", ids: reportChoices.map((choice) => choice.id) },
  {
    title: "Organización",
    ids: ["templates", "recurrence", "import", "adjust", "categories"],
  },
  {
    title: "Revisión",
    ids: ["review", "differences", "history", "voided", "counts", "health"],
  },
  {
    title: "Preferencias",
    ids: ["settings", "automation", "alerts", "updates"],
  },
];
const synonyms: Record<string, string> = {
  collection: "ingresos cobros ventas",
  expense: "gastos pagos",
  cash: "contar dinero",
  close: "cerrar reabrir",
  documents: "facturas tickets recibos justificantes",
  package: "asesor gestor gestoria zip",
  analysis: "excel csv pdf",
  report: "imprimir pdf seleccion",
  review: "duplicados",
  voided: "recuperar devolver restaurar reactivar papelera anulacion deshacer",
  queries: "filtros",
  settings: "configuracion preferencias copias seguridad apariencia",
  automation: "recordatorios",
  differences: "faltantes sobrantes",
  alerts: "alertas",
};

@Component({
  imports: [MatDialogModule, MatButtonModule, MatInputModule, Icon],
  template: `
    <header>
      <h2 mat-dialog-title>Buscar una acción</h2>
      <button mat-icon-button mat-dialog-close aria-label="Cerrar">
        <nx-icon name="close" />
      </button>
    </header>
    <div class="command-search">
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <nx-icon name="search" matPrefix />
        <mat-label>¿Qué quieres hacer?</mat-label>
        <input
          matInput
          id="action-search"
          #field
          autocomplete="off"
          placeholder="Entrada, facturas, cierre…"
          [value]="query()"
          (input)="query.set(field.value); list.scrollTop = 0"
          (keydown.arrowdown)="first($event, list)"
          (keydown.enter)="choose($event)"
        />
        @if (query()) {
          <button
            mat-icon-button
            matSuffix
            aria-label="Borrar búsqueda"
            (click)="query.set(''); field.focus(); list.scrollTop = 0"
          >
            <nx-icon name="close" />
          </button>
        }
      </mat-form-field>
    </div>
    <mat-dialog-content #list (keydown)="navigate($event, field, list)">
      @for (group of matches(); track group.title) {
        <section>
          <h3>{{ group.title }}</h3>
          @for (item of group.items; track item.id) {
            <button
              type="button"
              class="action"
              mat-button
              [mat-dialog-close]="item.id"
            >
              <span class="command-line">
                <nx-icon [name]="item.icon" />
                <span>{{ item.title }}</span>
                @if (item.keys) {
                  <kbd>{{ item.keys }}</kbd>
                }
              </span>
            </button>
          }
        </section>
      } @empty {
        <p role="status">
          No hay acciones para esa búsqueda. Prueba otra palabra o borra la
          búsqueda para verlas todas.
        </p>
      }
      @if (!query()) {
        <section class="help">
          <h3>Otros atajos</h3>
          <p>
            En el editor, guarda con {{ data.keys.save }} o usa
            {{ data.keys.again }} para guardar y añadir otro movimiento.
          </p>
          <p>
            En el libro, recorre los conceptos con ↑ y ↓. Pulsa Alt + Intro para
            ver el detalle.
          </p>
        </section>
      }
    </mat-dialog-content>
    <footer>
      <span>↑ ↓ &nbsp; Recorrer</span><span>Intro &nbsp; Abrir</span
      ><span>Esc &nbsp; Cerrar</span>
    </footer>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      height: 100%;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 14px 6px 22px;
    }
    h2[mat-dialog-title] {
      font: var(--mat-sys-title-large);
      color: var(--navy);
      margin: 0;
      padding: 0;
    }
    h2[mat-dialog-title]::before {
      display: none;
    }
    .command-search {
      padding: 8px 18px 12px;
      border-bottom: 1px solid var(--row-divider);
    }
    mat-form-field {
      width: 100%;
      nx-icon[matPrefix] {
        margin-inline: 14px 6px;
        color: var(--muted);
      }
    }
    mat-dialog-content {
      flex: 1;
      max-height: none;
      min-height: 0;
      padding: 0 12px 12px;
      scroll-padding-block: 6px;
      scrollbar-gutter: stable;
    }
    section {
      padding-block: 10px;
    }
    section + section {
      border-top: 1px solid var(--row-divider);
    }
    h3 {
      font: var(--mat-sys-label-medium);
      font-weight: 600;
      color: var(--muted);
      margin: 0 10px 4px;
    }
    button.action {
      width: 100%;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      height: auto;
      min-height: 44px;
      text-align: left;
      white-space: normal;
      color: var(--text);
      font: var(--mat-sys-body-large);
      padding: 8px 10px;
    }
    .command-line {
      display: flex;
      align-items: center;
      gap: 12px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .command-line nx-icon {
      flex: none;
      width: 19px;
      height: 19px;
      margin: 0;
      color: var(--teal);
    }
    .action:focus-visible {
      background: var(--nav-selected);
      outline-offset: -2px;
    }
    footer,
    kbd,
    p {
      font: var(--mat-sys-body-small);
      color: var(--muted);
    }
    kbd {
      white-space: nowrap;
      margin-inline-start: auto;
      padding: 3px 6px;
      border: 1px solid var(--panel-edge);
      border-radius: var(--radius-control);
      background: var(--surface-subtle);
    }
    footer {
      display: flex;
      align-items: center;
      gap: 20px;
      justify-content: center;
      flex-wrap: wrap;
      border-top: 1px solid var(--line);
      padding: 12px;
    }
    p {
      font: var(--mat-sys-body-medium);
      margin: 8px 10px;
    }
    @media (width < 600px) {
      .command-line {
        gap: 8px;
      }
      .action .command-line,
      kbd {
        font-size: 13px;
      }
      mat-dialog-content {
        padding-inline: 6px;
      }
    }
    @media (max-height: 500px), (width < 380px) {
      footer {
        display: none;
      }
    }
    @media (hover: none) and (pointer: coarse) {
      footer,
      .action kbd {
        display: none;
      }
    }
  `,
})
export class CommandDialog {
  readonly data = inject<{
    commands: BookCommand[];
    keys: { save: string; again: string };
  }>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<CommandDialog, string>);
  private readonly changes = inject(ChangeDetectorRef);
  readonly query = signal("");
  readonly matches = computed(() => {
    const words = normalizeSearch(this.query()).split(/\s+/);
    const available = this.data.commands.filter((command) => {
      if (!command.enabled()) return false;
      const label = normalizeSearch(
        command.title + " " + (synonyms[command.id] ?? ""),
      );
      return words.every((word) => label.includes(word));
    });
    return groups
      .map(({ title, ids }) => ({ title, items: actions(available, ids) }))
      .filter((group) => group.items.length);
  });
  first(event: Event, list: HTMLElement) {
    event.preventDefault();
    this.changes.detectChanges();
    list.querySelector<HTMLButtonElement>(".action")?.focus();
  }
  choose(event: Event) {
    if ((event as KeyboardEvent).isComposing || (event as KeyboardEvent).repeat)
      return;
    event.preventDefault();
    // El filtro puede haber cambiado antes de que Angular repinte la lista.
    const action = this.matches()[0]?.items[0];
    if (action) this.ref.close(action.id);
  }
  navigate(event: KeyboardEvent, input: HTMLInputElement, list: HTMLElement) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const buttons = Array.from(
      list.querySelectorAll<HTMLButtonElement>(".action"),
    );
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const next = index + (event.key === "ArrowUp" ? -1 : 1);
    if (next < 0) input.focus();
    else buttons[next]?.focus();
  }
}
