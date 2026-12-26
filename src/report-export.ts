import { computed, inject, signal } from "@angular/core";
import type { MatButton, MatIconButton } from "@angular/material/button";
import { MatDialog, MatDialogRef } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";
import { desktop } from "./api";
import { BookSecurity } from "./book-security.service";
import { ConfirmComponent } from "./confirm.component";
import { errorText } from "./ipc-error";
import {
  PdfExportDialogComponent,
  type PdfExportChoice,
  type PdfExportDialogData,
} from "./pdf-export-dialog.component";
import type { ReportGeneration } from "./report-generation";
import type { ReportSession } from "./report-session";
import { ReportsService } from "./reports.service";

export class ReportExport {
  private readonly ref = inject(MatDialogRef);
  private readonly service = inject(ReportsService);
  private readonly snack = inject(MatSnackBar);
  private readonly security = inject(BookSecurity);
  private readonly dialogs = inject(MatDialog);
  private exportAbort?: AbortController;
  readonly canCancelExport = signal(false);
  readonly canExport = computed(
    () =>
      !!this.session.report() &&
      !this.session.closing() &&
      !this.generation.busy() &&
      !this.session.exporting() &&
      !this.generation.changed(),
  );
  readonly canExportPdf = computed(
    () => this.canExport() && !!this.session.report()?.blob,
  );

  constructor(
    private readonly session: ReportSession,
    private readonly generation: ReportGeneration,
  ) {}

  private async confirmUnencryptedExport() {
    return firstValueFrom(
      this.dialogs
        .open(ConfirmComponent, {
          data: {
            title: "¿Guardar un informe sin cifrar?",
            message:
              "El archivo exportado se podrá abrir sin la contraseña del libro. Elige una carpeta en la que puedas protegerlo.",
            action: "Continuar",
          },
          width: "460px",
          maxWidth: "calc(100vw - 24px)",
        })
        .afterClosed(),
    );
  }

  private choosePdfAction(data: PdfExportDialogData) {
    return firstValueFrom(
      this.dialogs
        .open<PdfExportDialogComponent, PdfExportDialogData, PdfExportChoice>(
          PdfExportDialogComponent,
          {
            data,
            width: "500px",
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "calc(100dvh - 24px)",
            ariaLabelledBy: "pdf-export-title",
            autoFocus: data.printing ? "#pdf-print-cancel" : "#pdf-primary",
            delayFocusTrap: false,
            restoreFocus: false,
          },
        )
        .afterClosed(),
    );
  }

  async exportFile(
    type: "pdf" | "csv" | "xlsx" | "print",
    trigger?: MatButton | MatIconButton,
  ) {
    const report = this.session.report();
    const ready =
      type === "pdf" || type === "print"
        ? this.canExportPdf()
        : this.canExport();
    if (!report || !this.session.active || !ready) return;
    this.session.exporting.set(true);
    const session = this.session.book;
    const controller = new AbortController();
    this.exportAbort = controller;
    this.session.errorTitle.set(
      type === "print"
        ? "No se ha enviado el documento a la impresora"
        : "No se ha guardado el archivo",
    );
    this.session.error.set("");
    try {
      const protectedBook = this.security.state()?.protected === true;
      let pdfPassword: string | undefined;
      if (desktop && (type === "pdf" || (type === "print" && protectedBook))) {
        const choice = await this.choosePdfAction({
          protected: protectedBook,
          printing: type === "print",
        });
        if (!choice) return;
        if (choice.kind === "protected") {
          pdfPassword = choice.password;
          type = "pdf";
          this.session.errorTitle.set("No se ha guardado el archivo");
        }
      } else if (
        type !== "print" &&
        protectedBook &&
        !(await this.confirmUnencryptedExport())
      ) {
        return;
      }
      if (!this.session.active) return;
      if (type === "print") {
        const printed = await this.service.print(
          report,
          this.session.url,
          session,
          controller.signal,
        );
        if (printed && this.session.active)
          this.snack.open("Trabajo de impresión enviado.", "", {
            duration: 4000,
          });
        return;
      }
      this.canCancelExport.set(type !== "pdf");
      if (
        (await this.service.export(
          report,
          type,
          controller.signal,
          () => this.canCancelExport.set(false),
          session,
          pdfPassword,
        )) &&
        this.session.active
      )
        this.snack.open(
          pdfPassword === undefined
            ? `Archivo ${type.toUpperCase()} guardado.`
            : "PDF guardado con contraseña.",
          "",
          { duration: 3500 },
        );
    } catch (e) {
      if (!controller.signal.aborted && this.session.active)
        this.session.error.set(errorText(e));
    } finally {
      this.exportAbort = undefined;
      this.canCancelExport.set(false);
      this.session.exporting.set(false);
      if (
        trigger &&
        this.session.active &&
        this.dialogs.openDialogs.at(-1) === this.ref
      ) {
        const focused = document.activeElement;
        if (focused === document.body || focused?.id === this.ref.id) {
          trigger.focus(undefined, { preventScroll: true });
        }
      }
      this.generation.resume();
    }
  }
  cancelExport() {
    if (this.canCancelExport()) {
      this.canCancelExport.set(false);
      this.exportAbort?.abort();
    }
  }

  dispose() {
    this.exportAbort?.abort();
  }
}
