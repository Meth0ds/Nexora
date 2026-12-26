import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  input,
} from "@angular/core";
import { LiveAnnouncer } from "@angular/cdk/a11y";
import { ReactiveFormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { ErrorStateMatcher } from "@angular/material/core";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatTooltipModule } from "@angular/material/tooltip";
import { dissolve, morph, reflow } from "./motion";
import type { SetupDraft } from "./setup-draft";
import { Icon } from "./ui";

@Component({
  selector: "nx-setup-boxes",
  imports: [
    Icon,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatTooltipModule,
    ReactiveFormsModule,
  ],
  // A repeated name is wrong as soon as it is typed, in both fields.
  providers: [
    {
      provide: ErrorStateMatcher,
      useValue: {
        isErrorState: (control: { invalid: boolean } | null) =>
          !!control?.invalid,
      },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let boxes = draft().boxes.controls;
    <ul aria-label="Cajas del libro">
      @for (box of boxes; track box.controls.id.value; let i = $index) {
        <li>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Nombre de la caja</mat-label>
            <input
              matInput
              [formControl]="box.controls.name"
              [attr.aria-label]="
                'Nombre de la caja (' + (i + 1) + ' de ' + boxes.length + ')'
              "
              autocomplete="off"
              maxlength="100"
              required
            />
            <mat-error>{{ box.controls.name.getError("message") }}</mat-error>
          </mat-form-field>
          <button
            mat-icon-button
            type="button"
            disabledInteractive
            [disabled]="boxes.length === 1"
            [attr.aria-label]="
              'Quitar ' +
              (box.controls.name.value.trim() || 'la caja sin nombre')
            "
            [matTooltip]="
              boxes.length === 1
                ? 'El libro necesita al menos una caja'
                : 'Quitar'
            "
            (click)="remove(i)"
          >
            <nx-icon name="trash" />
          </button>
        </li>
      }
    </ul>
    <button mat-stroked-button type="button" class="add" (click)="add()">
      <nx-icon name="plus" /> Añadir caja
    </button>
  `,
  styles: `
    :host {
      display: block;
      container-type: inline-size;
    }
    ul {
      position: relative;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
      gap: var(--space-4);
      margin: 0 0 var(--space-4);
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      align-items: flex-start;
      gap: var(--space-1);
      min-width: 0;
    }
    mat-form-field {
      flex: 1;
      min-width: 0;
    }
    li button {
      margin-block-start: var(--space-2);
      color: var(--muted);
    }
  `,
})
export class SetupBoxesComponent {
  readonly draft = input.required<SetupDraft>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly announcer = inject(LiveAnnouncer);

  add() {
    const draft = this.draft();
    this.move(() => draft.addBox());
    this.focus(draft.boxes.length - 1, true);
  }

  remove(index: number) {
    const draft = this.draft();
    if (draft.boxes.length === 1) return;
    const name = draft.boxes.at(index).controls.name.value.trim();
    this.move(() => {
      const row =
        this.host.nativeElement.querySelectorAll<HTMLElement>("li")[index];
      if (row) dissolve(row);
      draft.removeBox(index);
    });
    void this.announcer.announce(name ? `${name} quitada` : "Caja quitada");
    this.focus(Math.min(index, draft.boxes.length - 1));
  }

  /** The rows travel to their places while the panel takes its new height. */
  private move(change: () => void) {
    const host = this.host.nativeElement;
    const rows = () => [
      ...host.querySelectorAll<HTMLElement>("li:not([inert]), .add"),
    ];
    morph(
      () => host.closest<HTMLElement>(".setup-step"),
      () => reflow(rows, change, this.injector),
      this.injector,
    );
  }

  private focus(index: number, select = false) {
    afterNextRender(
      () => {
        const field =
          this.host.nativeElement.querySelectorAll<HTMLInputElement>("input")[
            index
          ];
        field?.focus();
        if (select) field?.select();
      },
      { injector: this.injector },
    );
  }
}
