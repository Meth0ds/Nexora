import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";
import { MatListModule } from "@angular/material/list";
import { MatTabsModule } from "@angular/material/tabs";
import { Icon } from "../ui";
import { reportChoices, toolLabel } from "./navigation";
import type { BookNavigationComponent } from "./book-navigation.component";

@Component({
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatListModule,
    MatTabsModule,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <h2 id="compact-navigation">Navegación</h2>
      <button mat-icon-button mat-dialog-close aria-label="Cerrar navegación">
        <nx-icon name="close" />
      </button>
    </header>
    <mat-tab-group
      class="compact-navigation"
      mat-stretch-tabs="true"
      animationDuration="0ms"
      aria-label="Secciones de Nexora"
    >
      <mat-tab label="Libro">
        <mat-action-list>
          @for (item of nav.items(); track item.id) {
            @if (item.id !== "analysis") {
              <button
                mat-list-item
                [mat-dialog-close]="item.id"
                [disabled]="!item.enabled()"
                [attr.aria-current]="nav.page() === item.id ? 'page' : null"
              >
                <nx-icon matListItemIcon [name]="item.icon" />
                <span matListItemTitle>{{ item.title }}</span>
                @if (item.id === "tasks" && nav.pending()) {
                  <span matListItemLine>{{ nav.pendingText() }}</span>
                }
              </button>
            }
          }
        </mat-action-list>
      </mat-tab>
      <mat-tab label="Informes">
        <mat-action-list>
          @for (item of reports; track item.id) {
            <button
              mat-list-item
              [mat-dialog-close]="item.id"
              [disabled]="
                !nav.reportEnabled() ||
                (item.id === 'report' && nav.selectionPending())
              "
              [attr.aria-current]="nav.page() === item.id ? 'page' : null"
            >
              <nx-icon matListItemIcon [name]="item.icon" />
              <span matListItemTitle>{{ item.title }}</span>
              @if (item.hint) {
                <span matListItemLine>{{ item.hint }}</span>
              }
            </button>
          }
        </mat-action-list>
      </mat-tab>
      <mat-tab label="Herramientas">
        <mat-action-list>
          @for (group of nav.groups(); track group.title) {
            <h3>{{ group.title }}</h3>
            @for (item of group.items; track item.id) {
              <button
                mat-list-item
                [mat-dialog-close]="item.id"
                [disabled]="!item.enabled()"
                [attr.aria-current]="nav.page() === item.id ? 'page' : null"
              >
                <nx-icon matListItemIcon [name]="item.icon" /><span
                  matListItemTitle
                  >{{ label(item) }}</span
                >
              </button>
            }
          }
        </mat-action-list>
      </mat-tab>
    </mat-tab-group>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px 4px 20px;
    }
    h2 {
      font: var(--mat-sys-title-large);
      margin: 0;
      color: var(--navy);
    }
    h3 {
      font: var(--mat-sys-label-medium);
      margin: 10px 14px 0;
      color: var(--muted);
    }
    mat-tab-group {
      min-height: 0;
      flex: 1;
      --mat-tab-label-text-size: 13px;
    }
    mat-action-list {
      padding-inline: 8px;
    }
    button[mat-list-item] {
      border-radius: var(--radius-control);
    }
    button[aria-current] {
      background: var(--nav-selected);
    }
    nx-icon[matListItemIcon] {
      width: 20px;
      height: 20px;
      margin-inline: 10px 12px;
      color: var(--teal);
    }
    span[matListItemTitle] {
      font: var(--mat-sys-label-large);
    }
    span[matListItemLine] {
      font: var(--mat-sys-body-small);
      white-space: normal;
      overflow-wrap: anywhere;
    }
  `,
})
export class CompactNavigationComponent {
  readonly nav = inject<BookNavigationComponent>(MAT_DIALOG_DATA);
  readonly reports = reportChoices;
  readonly label = toolLabel;
}
