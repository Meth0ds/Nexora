import {
  ChangeDetectionStrategy,
  Component,
  Injectable,
  inject,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import {
  MAT_SNACK_BAR_DATA,
  MatSnackBar,
  MatSnackBarModule,
  MatSnackBarRef,
} from "@angular/material/snack-bar";
import { Icon } from "./ui";

interface Notice {
  message: string;
  error?: string;
  action?: string;
}

@Component({
  imports: [Icon, MatButtonModule, MatSnackBarModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div matSnackBarLabel>
      <nx-icon [name]="data.error ? 'error' : 'check'" />
      <div>
        <span>{{ data.message }}</span>
        @if (data.error) {
          <p>{{ data.error }}</p>
        }
      </div>
    </div>
    @if (data.action) {
      <div matSnackBarActions>
        <button mat-button matSnackBarAction (click)="ref.dismissWithAction()">
          {{ data.action }}
        </button>
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
    }
    [matSnackBarLabel] {
      flex: 1 1 164px;
      display: flex;
      gap: 10px;
      align-items: flex-start;
      min-width: 0;
      overflow-wrap: anywhere;
      max-height: 45dvh;
      overflow: auto;
    }
    span {
      font-weight: 550;
    }
    p {
      margin: 4px 0 0;
      font: var(--mat-sys-body-medium);
    }
    [matSnackBarActions] {
      margin-inline-start: auto;
    }
  `,
})
class MovementNotice {
  readonly data = inject<Notice>(MAT_SNACK_BAR_DATA);
  readonly ref = inject(MatSnackBarRef<MovementNotice>);
}

@Injectable({ providedIn: "root" })
export class MovementFeedback {
  private readonly snack = inject(MatSnackBar);

  success(message: string, action?: string, duration = action ? 10000 : 4000) {
    return this.show({ message, action }, duration);
  }

  failure(message: string, error: string) {
    return this.show({ message, error, action: "Cerrar" }, 0);
  }

  private show(data: Notice, duration: number) {
    return this.snack.openFromComponent(MovementNotice, {
      data,
      duration,
      announcementMessage: [data.message, data.error, data.action]
        .filter(Boolean)
        .join(" "),
    });
  }
}
