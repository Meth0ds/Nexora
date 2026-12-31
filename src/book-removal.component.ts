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
  output,
  signal,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { call } from "./api";
import { BookCoverComponent } from "./book-cover.component";
import type { BookSummary, CatalogBook } from "./book-workflows";
import { errorText } from "./ipc-error";
import { attachmentSize } from "./movement-attachment";
import { dissolve, morph, reflow } from "./motion";
import { SecurityCredentialComponent } from "./security-credential.component";
import { ErrorMessage, Icon } from "./ui";

type Step = "delete" | "deleted" | "list" | "purge" | "purged";

const titles: Record<Step, string> = {
  delete: "Eliminar libro",
  deleted: "Libro eliminado",
  list: "Libros eliminados",
  purge: "Eliminar para siempre",
  purged: "Eliminado para siempre",
};

/** Deletes books in two steps: first out of the list, then for good. */
@Component({
  selector: "nx-book-removal",
  imports: [
    BookCoverComponent,
    ErrorMessage,
    FormsModule,
    Icon,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatTooltipModule,
    NgTemplateOutlet,
    SecurityCredentialComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./book-removal.component.html",
  styleUrl: "./book-removal.component.scss",
})
export class BookRemovalComponent implements OnInit {
  /** The book to delete. Without one, the deleted books are listed. */
  readonly book = input<CatalogBook | null>(null);
  readonly readOnly = input(false);
  readonly dismiss = output();

  readonly step = signal<Step>("list");
  readonly back = signal(false);
  readonly title = computed(() => titles[this.step()]);
  readonly target = signal<BookSummary | null>(null);
  readonly books = signal<BookSummary[] | null>(null);
  readonly busy = signal(false);
  readonly error = signal("");
  readonly notice = signal("");
  readonly confirmation = signal("");
  readonly credential = signal("");
  readonly emergency = signal(false);
  readonly confirmed = computed(() => {
    const book = this.target();
    return (
      !!book &&
      this.confirmation().trim() === book.alias.trim() &&
      (!book.protected || !!this.credential())
    );
  });

  private readonly ref = inject<MatDialogRef<unknown>>(MatDialogRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);

  constructor() {
    this.destroy.onDestroy(() => this.credential.set(""));
  }

  ngOnInit() {
    const book = this.book();
    if (book) {
      this.step.set("delete");
      this.target.set({
        id: book.id,
        alias: book.alias,
        deleted_at: null,
        modified_at: null,
        bytes: null,
        protected: false,
      });
      void this.run(async () =>
        this.target.set(
          await call<BookSummary>("book_summary", { id: book.id }),
        ),
      );
    } else void this.load();
    this.focusHeading();
  }

  load() {
    return this.run(() => this.reload());
  }

  private async reload() {
    this.books.set(await call<BookSummary[]>("deleted_books"));
  }

  private async run(task: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.ref.disableClose = true;
    this.error.set("");
    try {
      await task();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(errorText(error));
    } finally {
      this.busy.set(false);
      this.ref.disableClose = false;
    }
  }

  private go(step: Step, back = false) {
    morph(
      () =>
        this.host.nativeElement.closest<HTMLElement>(".mdc-dialog__surface"),
      () => {
        this.back.set(back);
        this.error.set("");
        this.confirmation.set("");
        this.credential.set("");
        this.emergency.set(false);
        this.step.set(step);
      },
      this.injector,
    );
    this.focusHeading();
  }

  private focusHeading() {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>("h2")
          ?.focus({ preventScroll: true }),
      { injector: this.injector },
    );
  }

  remove() {
    const book = this.target();
    if (!book || this.readOnly()) return;
    return this.run(async () => {
      await call("delete_book", { id: book.id });
      this.go("deleted");
    });
  }

  undo() {
    const book = this.target();
    if (!book) return;
    return this.run(async () => {
      await call("restore_deleted_book", { id: book.id });
      this.dismiss.emit();
    });
  }

  recover(book: BookSummary, row: HTMLElement) {
    if (this.readOnly()) return;
    return this.run(async () => {
      this.notice.set("");
      const alias = await call<string>("restore_deleted_book", { id: book.id });
      const rows = () => [
        ...this.host.nativeElement.querySelectorAll<HTMLElement>(".deleted li"),
      ];
      dissolve(row);
      reflow(
        rows,
        () =>
          this.books.update(
            (books) => books?.filter((item) => item.id !== book.id) ?? null,
          ),
        this.injector,
      );
      this.notice.set(`«${alias}» vuelve a estar en tus libros.`);
      this.focusHeading();
    });
  }

  confirmPurge(book: BookSummary) {
    this.notice.set("");
    this.target.set(book);
    this.go("purge");
  }

  purge() {
    const book = this.target();
    if (!book || !this.confirmed() || this.readOnly()) return;
    return this.run(async () => {
      const credential = this.credential();
      this.credential.set("");
      await call("purge_deleted_book", {
        id: book.id,
        confirmation: this.confirmation(),
        ...(book.protected && { credential, recovery: this.emergency() }),
      });
      this.go("purged");
    });
  }

  async toList() {
    this.go("list", true);
    await this.load();
  }

  date(value: string | null) {
    return value
      ? new Date(value).toLocaleDateString("es-ES", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : "";
  }

  size(bytes: number | null) {
    return bytes === null ? "" : attachmentSize(bytes);
  }
}
