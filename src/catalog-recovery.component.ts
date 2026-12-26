import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { firstValueFrom } from "rxjs";
import { call } from "./api";
import type { CatalogRecovery } from "./book-workflows";
import { ConfirmComponent } from "./confirm.component";
import { errorText } from "./ipc-error";
import { ErrorMessage } from "./ui";

@Component({
  selector: "nx-catalog-recovery",
  imports: [MatButtonModule, MatProgressBarModule, ErrorMessage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./catalog-recovery.component.html",
  styleUrl: "./catalog-recovery.component.scss",
})
export class CatalogRecoveryComponent {
  private readonly dialogs = inject(MatDialog);
  private readonly destroy = inject(DestroyRef);
  protected readonly catalog = signal<CatalogRecovery | null>(null);
  protected readonly busy = signal(false);
  protected readonly restarting = signal(false);
  protected readonly error = signal("");

  constructor() {
    void this.load();
  }

  private async run(task: () => Promise<void>) {
    if (this.busy() || this.restarting()) return;
    this.busy.set(true);
    this.error.set("");
    try {
      await task();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      if (!this.destroy.destroyed) this.busy.set(false);
    }
  }

  protected load() {
    return this.run(async () => {
      const result = await call<CatalogRecovery>("inspect_book_catalog");
      if (!this.destroy.destroyed) this.catalog.set(result);
    });
  }

  protected open(id: string, label: string) {
    return this.run(async () => {
      const catalog = this.catalog();
      if (!catalog) return;
      const restore = catalog.reason !== "active_unavailable";
      const confirmed = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            width: "440px",
            data: {
              title: restore ? "Restaurar el catálogo" : "Abrir libro",
              message: restore
                ? "Nexora reconstruirá el listado con los datos disponibles y abrirá el libro elegido. Las carpetas y los archivos de los libros se conservan."
                : "Nexora abrirá el libro seleccionado con sus datos y su protección actuales.",
              details: [{ label: "Libro elegido", value: label }],
              action: restore ? "Restaurar y abrir" : "Abrir libro",
            },
          })
          .afterClosed(),
      );
      if (!confirmed || this.destroy.destroyed) return;
      await call("restore_book_catalog", { id, token: catalog.token });
      if (!this.destroy.destroyed) this.restarting.set(true);
    });
  }
}
