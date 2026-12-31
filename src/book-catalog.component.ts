import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  type OnInit,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatRippleModule } from "@angular/material/core";
import {
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { firstValueFrom } from "rxjs";
import { api, call } from "./api";
import { BookCoverComponent } from "./book-cover.component";
import { BookRemovalComponent } from "./book-removal.component";
import { BookSecurity } from "./book-security.service";
import type { BookCatalog, CatalogBook } from "./book-workflows";
import { ConfirmComponent } from "./confirm.component";
import { errorText } from "./ipc-error";
import { LicensingService } from "./licensing.service";
import { morph } from "./motion";
import { NewPasswordComponent } from "./new-password.component";
import { RecoveryKeyComponent } from "./recovery-key.component";
import { newPasswordIssue } from "./security-credential.component";
import type { RestorePreview } from "./types";
import { ErrorMessage, Icon } from "./ui";

type Step = "list" | "create" | "import";

const titles: Record<Step, string> = {
  list: "Libros de Nexora",
  create: "Crear un libro",
  import: "Importar una copia",
};

/** The user's books. Creating and importing have a step of their own. */
@Component({
  selector: "nx-book-catalog",
  imports: [
    BookCoverComponent,
    BookRemovalComponent,
    ErrorMessage,
    FormsModule,
    Icon,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatRippleModule,
    MatTooltipModule,
    NewPasswordComponent,
    RecoveryKeyComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./book-catalog.component.html",
  styleUrl: "./book-catalog.component.scss",
})
export class BookCatalogComponent implements OnInit {
  /** A copy already verified elsewhere: it goes straight to its step. */
  readonly checkedCopy = input<RestorePreview>();
  readonly unavailableActive = input(false);

  protected readonly step = signal<Step>("list");
  protected readonly back = signal(false);
  protected readonly moved = signal(false);
  protected readonly title = computed(() => titles[this.step()]);
  protected readonly catalog = signal<BookCatalog | null>(null);
  protected readonly removal = signal<{ book: CatalogBook | null } | null>(
    null,
  );
  protected readonly busy = signal(false);
  protected readonly switching = signal(false);
  protected readonly blocked = computed(() => this.busy() || this.switching());
  protected readonly error = signal("");
  protected readonly name = signal("");
  protected readonly copyPath = signal("");
  protected readonly fileName = computed(
    () => this.copyPath().split(/[\\/]/).at(-1) ?? "",
  );
  protected readonly copy = signal<RestorePreview | null>(null);
  protected readonly newRecovery = signal("");
  protected credential = "";
  protected password = "";
  protected passwordRepeat = "";
  protected recoveryConfirmation = "";
  protected rescue = false;

  protected readonly ref = inject<MatDialogRef<unknown>>(MatDialogRef);
  protected readonly security = inject(BookSecurity);
  protected readonly readOnly = inject(LicensingService).readOnly;
  protected readonly canAdd = computed(
    () => !this.readOnly() && !this.unavailableActive(),
  );
  /** Books only change from an open one: a locked screen cannot delete any. */
  protected readonly canRemove = computed(() => {
    const phase = this.security.state()?.phase;
    return this.canAdd() && (phase === "plain" || phase === "unlocked");
  });
  private readonly dialogs = inject(MatDialog);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    this.destroy.onDestroy(() => {
      this.credential = "";
      this.clearRecovery();
      if (!this.switching()) void this.discardCopy().catch(() => undefined);
    });
  }

  ngOnInit() {
    const checked = this.checkedCopy();
    if (checked) {
      this.step.set("import");
      this.copyPath.set(checked.path);
      this.setCopy(checked);
    }
    void this.load();
  }

  private async run(task: () => Promise<void>) {
    if (this.blocked()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try {
      await task();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
      this.ref.disableClose = this.switching();
    }
  }

  protected load() {
    return this.run(async () => this.catalog.set(await call("book_catalog")));
  }

  // Steps

  private resizeFor(change: () => void) {
    morph(
      () =>
        this.host.nativeElement.closest<HTMLElement>(".mdc-dialog__surface"),
      change,
      this.injector,
    );
  }

  private go(step: Step, focus: string) {
    this.resizeFor(() => {
      this.back.set(step === "list");
      this.moved.set(true);
      this.error.set("");
      this.step.set(step);
    });
    this.focus(focus);
  }

  private focus(selector: string) {
    if (!this.destroy.destroyed)
      afterNextRender(
        () =>
          this.host.nativeElement
            .querySelector<HTMLElement>(selector)
            ?.focus({ preventScroll: true }),
        { injector: this.injector },
      );
  }

  protected startCreate() {
    if (this.blocked()) return;
    this.name.set("");
    this.go("create", "input");
  }

  protected startImport() {
    if (this.blocked()) return;
    this.name.set("");
    this.go("import", "h2");
    void this.chooseCopy();
  }

  protected toList() {
    if (this.blocked()) return;
    void this.discardCopy().catch(() => undefined);
    this.copyPath.set("");
    this.credential = "";
    this.rescue = false;
    this.clearRecovery();
    this.go("list", "h2");
  }

  protected openRemoval(book: CatalogBook | null) {
    if (this.blocked()) return;
    this.resizeFor(() => this.removal.set({ book }));
  }

  protected async closeRemoval() {
    // The list is read first, so the window changes size only once.
    await this.load();
    this.resizeFor(() => {
      this.back.set(true);
      this.moved.set(true);
      this.removal.set(null);
    });
    this.focus("h2");
  }

  // Changing book

  private async changeBook(
    action: object,
    title = this.name().trim() || "libro",
  ) {
    this.switching.set(true);
    try {
      await this.security.switchBook(action, title);
      if (!this.destroy.destroyed) this.ref.close();
    } finally {
      if (!this.destroy.destroyed) this.switching.set(false);
    }
  }

  protected openBook(id: string) {
    const name = this.catalog()?.books.find((book) => book.id === id)?.alias;
    return this.run(() => this.changeBook({ type: "open", id }, name));
  }

  protected recoverBook(id: string) {
    return this.run(async () => {
      const confirmed = await firstValueFrom(
        this.dialogs
          .open(ConfirmComponent, {
            width: "440px",
            data: {
              title: "Recuperar libro en el catálogo",
              message:
                "Nexora añadirá la carpeta al listado y abrirá el libro con sus datos y su protección actuales.",
              details: [{ label: "Carpeta", value: id }],
              action: "Recuperar y abrir",
            },
          })
          .afterClosed(),
      );
      if (confirmed && !this.destroy.destroyed)
        await this.changeBook({ type: "recover", id }, "libro recuperado");
    });
  }

  protected confirmBook(token?: string) {
    const alias = this.name();
    if (!alias.trim()) return;
    return this.run(async () => {
      if (token && this.copy()?.encrypted) {
        if (!this.newRecovery() || !this.recoveryConfirmation.trim())
          throw new Error(
            "Genera la clave de emergencia y confírmala para continuar.",
          );
        const issue = newPasswordIssue(this.password, this.passwordRepeat);
        if (issue) throw new Error(issue.message);
        await this.changeBook({
          type: "import",
          alias,
          token,
          password: this.password,
          recovery_confirmation: this.recoveryConfirmation,
        });
        this.clearRecovery();
      } else
        await this.changeBook({
          type: token ? "import" : "create",
          alias,
          token,
        });
    });
  }

  // Copies

  protected chooseCopy() {
    return this.run(async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const path = await open({
        multiple: false,
        filters: [{ name: "Copias Nexora", extensions: ["nexora", "sqlite"] }],
      });
      if (typeof path !== "string" || this.destroy.destroyed) return;
      await this.discardCopy();
      this.clearRecovery();
      this.copyPath.set(path);
      this.setCopy(await api.inspect(path));
    });
  }

  protected inspectCopy() {
    return this.run(async () => {
      const credential = this.credential;
      this.credential = "";
      this.setCopy(await api.inspect(this.copyPath(), credential, this.rescue));
    });
  }

  protected generateRecovery(token: string) {
    return this.run(async () => {
      this.recoveryConfirmation = "";
      this.newRecovery.set(
        await call<string>("new_book_recovery_code", { token }),
      );
    });
  }

  private setCopy(copy: RestorePreview) {
    this.copy.set(copy);
    if (!this.name().trim()) this.name.set(copy.business);
  }

  private async discardCopy() {
    const token = this.copy()?.token;
    this.copy.set(null);
    if (token) await call("discard_backup_preview", { token });
  }

  private clearRecovery() {
    this.password = "";
    this.passwordRepeat = "";
    this.recoveryConfirmation = "";
    this.newRecovery.set("");
  }
}
