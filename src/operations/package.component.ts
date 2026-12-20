import { BreakpointObserver } from "@angular/cdk/layout";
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
  output,
  signal,
  viewChild,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatSelectModule } from "@angular/material/select";
import { MatStepper, MatStepperModule } from "@angular/material/stepper";
import {
  MatPaginatorModule,
  MatPaginatorIntl,
} from "@angular/material/paginator";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { DeviceSettings } from "../device-preferences";
import { dateLabel, money } from "../money";
import { attachmentSize } from "../movement-attachment";
import { normalizeSearch } from "../search-text";
import { Icon } from "../ui";
import {
  MAX_ATTACHMENT_BYTES,
  net,
  type FileInfo,
  type Row,
  type Summary,
} from "./model";
import { issues, summary } from "./reports";

function pagination() {
  const intl = new MatPaginatorIntl();
  intl.nextPageLabel = "Página siguiente";
  intl.previousPageLabel = "Página anterior";
  intl.getRangeLabel = (page, size, total) =>
    total
      ? page * size +
        1 +
        "–" +
        Math.min((page + 1) * size, total) +
        " de " +
        total
      : "0 de 0";
  return intl;
}

@Component({
  selector: "nx-advisor-package",
  imports: [
    MatButtonModule,
    MatCardModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatStepperModule,
    MatPaginatorModule,
    MatSlideToggleModule,
    MatProgressBarModule,
    Icon,
  ],
  providers: [{ provide: MatPaginatorIntl, useFactory: pagination }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./package.component.html",
  styleUrls: ["./shared.scss", "./package.component.scss"],
})
export class PackageComponent {
  readonly data = input.required<Summary>();
  readonly rows = input.required<Row[]>();
  readonly busy = input(false);
  readonly prepare = output<void>();
  readonly previousMonth = output<void>();
  readonly save = output<FileInfo[]>();
  readonly step = signal(1);
  readonly titles = [
    "Periodo",
    "Documentación",
    "Incidencias",
    "Vista previa",
    "Generar",
  ];
  readonly descriptions = [
    "Revisa el periodo",
    "Documentación para la asesoría",
    "Revisa las incidencias",
    "Resumen de la entrega",
    "Guardar en este equipo",
  ];
  readonly narrow = toSignal(
    inject(BreakpointObserver).observe("(max-width: 760px)"),
  );
  private readonly wizard = viewChild.required(MatStepper);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroy = inject(DestroyRef);
  private readonly device = inject(DeviceSettings);
  readonly privateMode = computed(() => this.device.value().privacy);
  readonly size = attachmentSize;
  readonly date = dateLabel;
  readonly maxBytes = MAX_ATTACHMENT_BYTES;
  readonly currency = (value: string | bigint) =>
    this.privateMode() ? "••••" : money(value);
  readonly net = computed(() => net(this.data().total));
  readonly closing = computed(() => BigInt(this.data().opening) + this.net());
  readonly archive = computed(
    () => "Asesoria_" + this.data().from + "_" + this.data().to + ".zip",
  );
  readonly included = [
    ["PDF", "Resumen económico, cierres e incidencias"],
    ["Excel", "Libro de movimientos"],
    ["CSV", "Movimientos, actividad e índice documental"],
    ["JSON", "Manifiesto de la entrega"],
  ];
  readonly files = computed(() =>
    this.rows().flatMap((r) =>
      r.voided
        ? []
        : r.files.map((f) => ({
            f,
            r,
            search: normalizeSearch(
              [r.concept, f.name, f.note?.supplier, f.note?.reference].join(
                " ",
              ),
            ),
          })),
    ),
  );
  readonly include = signal(false);
  readonly excluded = signal(new Set<string>());
  readonly authorized = computed(() =>
    this.include()
      ? this.files()
          .filter(({ f }) => !this.excluded().has(f.id))
          .map(({ f }) => f)
      : [],
  );
  readonly bytes = computed(() =>
    this.authorized().reduce((sum, f) => sum + f.size, 0),
  );
  readonly overLimit = computed(() => this.bytes() > this.maxBytes);
  readonly usage = computed(() =>
    Math.min(100, (this.bytes() / this.maxBytes) * 100),
  );
  readonly query = signal("");
  readonly filePage = signal(0);
  readonly issuePage = signal(0);
  readonly pageSize = 6;
  readonly matches = computed(() => {
    const term = normalizeSearch(this.query());
    return this.files().filter((item) => item.search.includes(term));
  });
  readonly matchingSelection = computed(
    () => this.matches().filter(({ f }) => !this.excluded().has(f.id)).length,
  );
  readonly hiddenSelection = computed(
    () => this.authorized().length - this.matchingSelection(),
  );
  readonly searching = computed(() => !!normalizeSearch(this.query()));
  readonly incidents = computed(() =>
    issues(this.rows(), this.data())
      .slice(1)
      .map(([date, concept, reason, id]) => ({
        date,
        concept,
        reason:
          this.privateMode() && reason.includes("€")
            ? "Diferencia pendiente de ••••"
            : reason,
        group: !id
          ? "Cierres"
          : reason === "Sin justificante"
            ? "Justificantes"
            : "Categorías",
      })),
  );
  readonly groups = ["Justificantes", "Categorías", "Cierres"];
  readonly group = signal("");
  readonly counts = computed(() =>
    this.groups.map((label) => ({
      label,
      count: this.incidents().filter((i) => i.group === label).length,
    })),
  );
  readonly filteredIssues = computed(() =>
    this.incidents().filter((i) => !this.group() || i.group === this.group()),
  );
  readonly totals = computed(() =>
    summary(this.data())
      .slice(1)
      .map(([label, value]) => ({
        label,
        value: this.privateMode() && value.includes("€") ? "••••" : value,
      })),
  );
  readonly voided = computed(
    () => this.rows().filter((row) => row.voided).length,
  );

  toggle(id: string) {
    this.excluded.update((ids) => {
      const next = new Set(ids);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  selectMatches(include: boolean) {
    const next = new Set(this.excluded());
    for (const { f } of this.matches()) {
      if (include) next.delete(f.id);
      else next.add(f.id);
    }
    this.excluded.set(next);
  }
  page<T>(items: T[], index: number) {
    return items.slice(index * this.pageSize, (index + 1) * this.pageSize);
  }
  resetSelection() {
    this.include.set(false);
    this.excluded.set(new Set());
    this.query.set("");
    this.filePage.set(0);
    this.group.set("");
    this.issuePage.set(0);
  }
  advance() {
    if (this.destroy.destroyed || (this.step() > 1 && this.overLimit())) return;
    const wizard = this.wizard();
    if (wizard.selected) wizard.selected.completed = true;
    wizard.next();
  }
  changed(index: number) {
    this.step.set(index + 1);
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const title = host.querySelector<HTMLElement>("[data-step-title]");
        title?.focus({ preventScroll: true });
        const area = host.closest(".page-content");
        if (this.narrow()?.matches) title?.scrollIntoView({ block: "start" });
        else area?.scrollTo(0, 0);
      },
      { injector: this.injector },
    );
  }
}
