import { MatButtonModule } from "@angular/material/button";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnDestroy,
  signal,
} from "@angular/core";
import {
  MatDialogModule,
  MAT_DIALOG_DATA,
  MatDialogRef,
} from "@angular/material/dialog";
import { SecurityCredentialComponent } from "./security-credential.component";

export type PdfExportChoice =
  | { kind: "protected"; password: string }
  | { kind: "plain" }
  | { kind: "print" };

export interface PdfExportDialogData {
  protected: boolean;
  printing?: boolean;
}

@Component({
  standalone: true,
  imports: [MatButtonModule, MatDialogModule, SecurityCredentialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      form {
        display: contents;
      }
      .pdf-credentials {
        display: grid;
        gap: var(--space-4);
      }
      p {
        overflow-wrap: anywhere;
      }
      mat-dialog-actions {
        padding: var(--space-4) var(--space-6);
        gap: var(--space-2);
        border-top: 1px solid var(--line);
      }
      mat-dialog-actions button {
        max-inline-size: 100%;
        white-space: normal;
      }
    `,
  ],
  template: `
    <h2 mat-dialog-title id="pdf-export-title" tabindex="-1">
      @switch (step()) {
        @case ("password") {
          Contraseña del PDF
        }
        @case ("confirm-plain") {
          Guardar PDF sin contraseña
        }
        @case ("print") {
          Imprimir informe
        }
        @default {
          Guardar PDF
        }
      }
    </h2>
    <form novalidate (submit)="$event.preventDefault(); saveProtected()">
      <mat-dialog-content>
        @switch (step()) {
          @case ("password") {
            <p>
              Usa una contraseña distinta de la del libro. Quien reciba el PDF
              necesitará esta contraseña para abrirlo.
            </p>
            <p>
              Usa de 15 a 127 caracteres, con letras de la A a la Z, números,
              espacios o símbolos como !, # y %.
            </p>
            <div class="pdf-credentials">
              <nx-security-credential
                label="Contraseña del PDF"
                autocomplete="new-password"
                fieldName="pdf-password"
                [(value)]="password"
                (valueChange)="issue.set('')"
              />
              <nx-security-credential
                label="Repite la contraseña"
                autocomplete="new-password"
                fieldName="pdf-confirmation"
                [(value)]="confirmation"
                (valueChange)="issue.set('')"
              />
            </div>
            @if (issue()) {
              <p class="field-error" role="alert">{{ issue() }}</p>
            }
          }
          @case ("confirm-plain") {
            <p>
              El libro está cifrado. Cualquiera que obtenga este PDF podrá
              abrirlo sin contraseña.
            </p>
          }
          @case ("print") {
            <p>
              El libro está cifrado. La impresora recibirá los datos del
              informe. Si imprimes a PDF, el archivo podrá abrirse sin
              contraseña.
            </p>
          }
          @default {
            <p>
              @if (data.protected) {
                El libro está cifrado. Protege también este PDF para que solo
                pueda abrirlo quien conozca su contraseña.
              } @else {
                Puedes exigir una contraseña para abrir el archivo PDF.
              }
            </p>
          }
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        @switch (step()) {
          @case ("password") {
            <button mat-button type="button" (click)="back()">Volver</button>
            <button mat-flat-button type="submit">
              Guardar con contraseña
            </button>
          }
          @case ("confirm-plain") {
            <button mat-button type="button" id="pdf-back" (click)="back()">
              Volver
            </button>
            <button
              mat-flat-button
              type="button"
              (click)="ref.close({ kind: 'plain' })"
            >
              Guardar sin contraseña
            </button>
          }
          @case ("print") {
            <button
              mat-button
              id="pdf-print-cancel"
              type="button"
              (click)="ref.close()"
            >
              Cancelar
            </button>
            <button
              mat-stroked-button
              id="pdf-print-protected"
              type="button"
              (click)="chooseProtected()"
            >
              Guardar con contraseña
            </button>
            <button
              mat-flat-button
              type="button"
              (click)="ref.close({ kind: 'print' })"
            >
              Abrir impresión
            </button>
          }
          @default {
            <button mat-button type="button" (click)="ref.close()">
              Cancelar
            </button>
            @if (data.protected) {
              <button mat-stroked-button type="button" (click)="choosePlain()">
                Guardar sin contraseña
              </button>
              <button
                mat-flat-button
                type="button"
                id="pdf-primary"
                (click)="chooseProtected()"
              >
                Guardar con contraseña
              </button>
            } @else {
              <button
                mat-stroked-button
                type="button"
                (click)="chooseProtected()"
              >
                Guardar con contraseña
              </button>
              <button
                mat-flat-button
                type="button"
                id="pdf-primary"
                (click)="choosePlain()"
              >
                Guardar sin contraseña
              </button>
            }
          }
        }
      </mat-dialog-actions>
    </form>
  `,
})
export class PdfExportDialogComponent implements OnDestroy {
  readonly data = inject<PdfExportDialogData>(MAT_DIALOG_DATA);
  readonly ref = inject(
    MatDialogRef<PdfExportDialogComponent, PdfExportChoice>,
  );
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly step = signal<"choice" | "password" | "confirm-plain" | "print">(
    this.data.printing ? "print" : "choice",
  );
  readonly password = signal("");
  readonly confirmation = signal("");
  readonly issue = signal("");

  chooseProtected() {
    this.step.set("password");
    this.focus('[name="pdf-password"]');
  }

  choosePlain() {
    if (this.data.protected) {
      this.step.set("confirm-plain");
      this.focus("#pdf-back");
    } else {
      this.ref.close({ kind: "plain" });
    }
  }

  back() {
    this.clear();
    this.step.set(this.data.printing ? "print" : "choice");
    this.focus(this.data.printing ? "#pdf-print-protected" : "#pdf-primary");
  }

  saveProtected() {
    if (this.step() !== "password") return;
    const password = this.password();
    if (password.length < 15 || password.length > 127 || !password.trim()) {
      this.issue.set("Introduce una contraseña de 15 a 127 caracteres.");
      this.focus('[name="pdf-password"]');
      return;
    }
    if (/[^\x20-\x7E]/.test(password)) {
      this.issue.set(
        "Usa letras sin tildes ni ñ, números, espacios o símbolos ASCII.",
      );
      this.focus('[name="pdf-password"]');
      return;
    }
    if (password !== this.confirmation()) {
      this.issue.set("Las contraseñas no coinciden.");
      this.focus('[name="pdf-confirmation"]');
      return;
    }
    this.clear();
    this.ref.close({ kind: "protected", password });
  }

  ngOnDestroy() {
    this.clear();
  }

  private clear() {
    this.password.set("");
    this.confirmation.set("");
    this.issue.set("");
  }

  private focus(selector: string) {
    afterNextRender(
      () =>
        this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(),
      {
        injector: this.injector,
      },
    );
  }
}
