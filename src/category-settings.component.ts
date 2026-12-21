import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatCardModule } from "@angular/material/card";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { Icon } from "./ui";
import { normalizeSearch } from "./search-text";
import {
  afterNextRender,
  ElementRef,
  Injector,
  viewChild,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { MatInputModule } from "@angular/material/input";
import { MoneyInputDirective } from "./money-input.directive";
import { BookService, errorText, SavedRefreshError } from "./book.service";
import { LicensingService } from "./licensing.service";
import { UpdaterService } from "./updater.service";
import {
  suggestedCategory,
  categoryDraft,
  newCategory,
  saveCategory,
  type Category,
} from "./category-model";
import { inputMoney, parseMoney } from "./money";

@Component({
  selector: "nx-category-settings",
  imports: [
    FormsModule,
    MatCardModule,
    MatMenuModule,
    MatTooltipModule,
    MatExpansionModule,
    MatSlideToggleModule,
    Icon,
    MatButtonModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    MoneyInputDirective,
  ],
  templateUrl: "./category-settings.component.html",
  styleUrl: "./category-settings.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CategorySettingsComponent {
  private readonly injector = inject(Injector);
  private readonly nameInput =
    viewChild<ElementRef<HTMLInputElement>>("nameInput");
  private readonly newButton = viewChild("newButton", { read: ElementRef });
  private readonly store = inject(BookService);
  private readonly licensing = inject(LicensingService);
  private readonly updater = inject(UpdaterService);
  readonly busy = signal(false);
  readonly blocked = computed(
    () =>
      this.licensing.readOnly() ||
      this.store.refreshRequired() ||
      this.busy() ||
      this.updater.locked() ||
      this.store.saving(),
  );
  readonly draft = signal(categoryDraft(this.store.book()!));
  private baseline = this.draft();
  readonly search = signal("");
  readonly tones = [
    ["Verde Nexora", "#006f68"],
    ["Océano", "#1e6cab"],
    ["Violeta", "#715398"],
    ["Frambuesa", "#af3b69"],
    ["Terracota", "#ae4b29"],
    ["Ámbar", "#966500"],
  ] as const;
  readonly icons = [
    "◆",
    "⚡",
    "☀",
    "⚙",
    "✚",
    "✦",
    "◉",
    "▲",
    "€",
    "↗",
    "⌂",
    "✈",
  ];
  readonly visible = computed(() => {
    const term = normalizeSearch(this.search());
    return this.draft().items.filter((item) =>
      [item.name, item.parent, ...item.aliases].some((alias) =>
        normalizeSearch(alias).includes(term),
      ),
    );
  });
  readonly active = computed(() =>
    this.draft().items.filter((item) => !item.archived),
  );
  readonly canMerge = computed(() =>
    this.active().some((item) => item.name !== this.original()),
  );
  readonly editor = signal<Category | null>(null);
  readonly original = signal("");
  readonly target = signal("");
  readonly limit = signal(this.savedLimit());
  readonly example = signal("");
  readonly suggestion = computed(() =>
    suggestedCategory(this.example(), this.draft()),
  );
  readonly match = signal("");
  readonly destination = signal("");
  readonly error = signal("");
  readonly message = signal("");
  readonly hasChanges = computed(
    () =>
      this.draft() !== this.baseline ||
      this.limit() !== this.savedLimit() ||
      !!this.editor() ||
      !!this.match() ||
      !!this.destination(),
  );

  private savedLimit() {
    return this.baseline.limit_cents
      ? inputMoney(this.baseline.limit_cents)
      : "";
  }

  count(item: Category) {
    const counts = this.store.book()?.category_counts ?? {};
    return [item.name, ...item.aliases].reduce(
      (sum, name) => sum + (Object.hasOwn(counts, name) ? counts[name] : 0),
      0,
    );
  }

  edit(item: Category = newCategory()) {
    this.original.set(item.name);
    this.target.set("");
    this.editor.set({ ...item });
    afterNextRender(() => this.nameInput()?.nativeElement.focus(), {
      injector: this.injector,
    });
    this.error.set("");
    this.message.set("");
  }

  finishEdit() {
    this.editor.set(null);
    this.error.set("");
    afterNextRender(() => this.newButton()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  apply(item: Category) {
    try {
      this.draft.set(
        saveCategory(this.draft(), this.original(), item, this.target()),
      );
      if (this.destination() && this.destination() === this.original()) {
        this.destination.set(
          item.archived && !this.target()
            ? ""
            : this.target() || item.name.trim(),
        );
      }
      this.search.set("");
      this.finishEdit();
      this.message.set("");
    } catch (e) {
      this.error.set(errorText(e));
    }
  }

  reorder(kind: "items" | "rules", from: number, to: number) {
    if (this.blocked() || from === to) return;
    const draft = this.draft();
    if (!draft[kind][from] || !draft[kind][to]) return;
    const moved = <T>(values: T[]) => {
      const list = [...values];
      const [picked] = list.splice(from, 1);
      list.splice(to, 0, picked);
      return list;
    };
    this.draft.set(
      kind === "items"
        ? { ...draft, items: moved(draft.items) }
        : { ...draft, rules: moved(draft.rules) },
    );
    this.message.set("");
  }

  addRule() {
    const contains = this.match().trim(),
      category = this.destination();
    if (!contains || !this.active().some((item) => item.name === category))
      return;
    if (
      this.draft().rules.some(
        (rule) => rule.contains.toLowerCase() === contains.toLowerCase(),
      )
    ) {
      this.error.set("Ya hay una regla para ese texto.");
      return;
    }
    this.draft.update((d) => ({
      ...d,
      rules: [...d.rules, { contains, category }],
    }));
    this.match.set("");
    this.destination.set("");
    this.error.set("");
    this.message.set("");
  }

  removeRule(index: number) {
    this.draft.update((d) => ({
      ...d,
      rules: d.rules.filter((_, i) => i !== index),
    }));
    this.message.set("");
  }

  discard() {
    this.baseline = categoryDraft(this.store.book()!);
    this.draft.set(this.baseline);
    this.example.set("");
    this.limit.set(this.savedLimit());
    this.editor.set(null);
    this.match.set("");
    this.destination.set("");
    this.error.set("");
    this.message.set("");
  }

  async save() {
    if (this.blocked() || !this.hasChanges()) return;
    this.error.set("");
    this.message.set("");
    if (this.editor() || this.match() || this.destination()) {
      this.error.set(
        "Termina o cancela la edición de la categoría o regla antes de guardar.",
      );
      return;
    }
    this.busy.set(true);
    try {
      const limit_cents = this.limit().trim() ? parseMoney(this.limit()) : "";
      await this.store.mutate({
        type: "save_category_settings",
        operation: crypto.randomUUID(),
        settings: { ...this.draft(), limit_cents },
      });
      this.discard();
      this.message.set("Categorías y reglas guardadas.");
    } catch (e) {
      if (e instanceof SavedRefreshError) {
        this.baseline = {
          ...this.draft(),
          limit_cents: this.limit().trim() ? parseMoney(this.limit()) : "",
          revision: this.draft().revision + 1,
        };
        this.draft.set(this.baseline);
        this.limit.set(this.savedLimit());
      }
      this.error.set(errorText(e));
    } finally {
      this.busy.set(false);
    }
  }
}
