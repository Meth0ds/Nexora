import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  viewChildren,
  ViewEncapsulation,
} from "@angular/core";
import { SafeResourceUrl } from "@angular/platform-browser";
import { MatButtonModule } from "@angular/material/button";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import type { PDFDocumentLoadingTask } from "pdfjs-dist";
import { ReportPageComponent, type LoadedPdf } from "./report-page.component";
import { findInPage, indexPage, type Hit, type PageIndex } from "./pdf-search";
import { openPdf, pdfEngine } from "./pdf-engine";
import { isMacPlatform } from "./platform";
import { Icon } from "./ui";

@Component({
  selector: "nx-report-preview",
  imports: [
    MatButtonModule,
    MatProgressBarModule,
    MatTooltipModule,
    Icon,
    ReportPageComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrl: "./report-preview.component.scss",
  host: {
    role: "region",
    "[attr.aria-label]": "label()",
    "(window:keydown)": "shortcut($event)",
  },
  template: `
    @if (pdf() && !fallback()) {
      <div
        class="report-preview-controls"
        role="group"
        aria-label="Controles de la vista previa"
        [class.searching]="searching()"
      >
        @if (searching()) {
          <div class="report-preview-search" role="search">
            <nx-icon name="search" />
            <input
              #searchInput
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              enterkeyhint="search"
              placeholder="Concepto o importe"
              aria-label="Buscar en el documento"
              [value]="query()"
              (input)="search(searchInput.value)"
              (keydown)="searchKey($event)"
            />
            <span
              class="report-preview-found"
              role="status"
              [class.none]="unmatched()"
            >
              @if (hits().length) {
                <span aria-hidden="true"
                  >{{ position() }} de {{ hits().length }}</span
                >
                <span class="sr-only"
                  >Resultado {{ position() }} de {{ hits().length }}, página
                  {{ current()?.page }}</span
                >
              } @else if (unmatched()) {
                {{ textless() ? "Sin texto" : "Sin resultados" }}
              } @else if (indexing() && query().trim().length > 1) {
                Buscando…
              }
            </span>
            <button
              mat-icon-button
              type="button"
              aria-label="Resultado anterior"
              disabledInteractive
              [disabled]="!hits().length"
              (click)="step(-1)"
            >
              <nx-icon name="up" />
            </button>
            <button
              mat-icon-button
              type="button"
              aria-label="Resultado siguiente"
              disabledInteractive
              [disabled]="!hits().length"
              (click)="step(1)"
            >
              <nx-icon name="down" />
            </button>
            <button
              mat-icon-button
              type="button"
              aria-label="Cerrar búsqueda"
              (click)="closeSearch()"
            >
              <nx-icon name="close" />
            </button>
          </div>
        } @else {
          <div class="report-preview-pages">
            @if (pageCount() > 1) {
              <button
                mat-icon-button
                type="button"
                aria-label="Página anterior"
                matTooltip="Página anterior"
                disabledInteractive
                [disabled]="pageNumber() === 1"
                (click)="goToPage(pageNumber() - 1)"
              >
                <nx-icon class="previous-page" name="chevron" />
              </button>
              <input
                #pageInput
                type="number"
                min="1"
                [max]="pageCount()"
                step="1"
                aria-label="Número de página"
                inputmode="numeric"
                [value]="pageNumber()"
                (keydown.enter)="jump($event, pageInput)"
                (blur)="pageInput.value = pageNumber().toString()"
              />
              <span class="report-preview-page-count" aria-hidden="true"
                >/ {{ pageCount() }}</span
              >
              <button
                mat-icon-button
                type="button"
                aria-label="Página siguiente"
                matTooltip="Página siguiente"
                disabledInteractive
                [disabled]="pageNumber() === pageCount()"
                (click)="goToPage(pageNumber() + 1)"
              >
                <nx-icon name="chevron" />
              </button>
              <span class="sr-only" role="status"
                >Página {{ pageNumber() }} de {{ pageCount() }}</span
              >
            } @else {
              <span class="report-preview-page-count">1 página</span>
            }
          </div>
          <div
            class="report-preview-zoom"
            role="group"
            aria-label="Zoom de la vista previa"
          >
            <button
              mat-icon-button
              type="button"
              aria-label="Reducir zoom"
              matTooltip="Reducir zoom"
              disabledInteractive
              [disabled]="zoom() <= 100"
              (click)="setZoom(zoom() - 25)"
            >
              <nx-icon name="minus" />
            </button>
            <button
              mat-button
              type="button"
              [attr.aria-label]="
                'Zoom ' + zoom() + ' por ciento. Ajustar al ancho'
              "
              matTooltip="Ajustar al ancho"
              (click)="setZoom(100)"
            >
              {{ zoom() }} %
            </button>
            <button
              mat-icon-button
              type="button"
              aria-label="Ampliar zoom"
              matTooltip="Ampliar zoom"
              disabledInteractive
              [disabled]="zoom() >= 200"
              (click)="setZoom(zoom() + 25)"
            >
              <nx-icon name="plus" />
            </button>
          </div>
          <button
            #searchButton
            class="report-preview-find"
            mat-icon-button
            type="button"
            aria-label="Buscar en el documento"
            [attr.aria-keyshortcuts]="mac ? 'Meta+F' : 'Control+F'"
            [matTooltip]="
              'Buscar en el documento (' + (mac ? '⌘F' : 'Ctrl+F') + ')'
            "
            (click)="openSearch()"
          >
            <nx-icon name="search" />
          </button>
        }
      </div>
    }
    @if (fallback()) {
      @if (allowSystemPreview() && systemUrl(); as url) {
        <p class="report-preview-message" role="status">
          Se ha abierto el visor del sistema. También puedes usar Guardar PDF o
          Imprimir.
        </p>
        <iframe [src]="url" title="Vista previa del sistema"></iframe>
      } @else {
        <p class="report-preview-message" role="status">
          No se pudo mostrar este PDF dentro de Nexora. Puedes guardar una copia
          para revisarla.
        </p>
      }
    }
    <div
      #viewport
      class="report-preview-scroll"
      [hidden]="fallback()"
      tabindex="0"
      role="group"
      aria-label="Contenido del documento"
      (scroll)="track()"
    >
      @if (!ready()) {
        <div class="report-preview-loading">
          <mat-progress-bar mode="indeterminate" aria-label="Cargando el PDF" />
        </div>
      }
      <div #sheets class="report-preview-sheets" [class.waiting]="!ready()">
        @if (pdf(); as loaded) {
          @for (number of numbers(); track number) {
            <nx-report-page
              [pdf]="loaded"
              [number]="number"
              [count]="pageCount()"
              [width]="width()"
              [zoom]="zoom()"
              [near]="near().has(number)"
              [hits]="marks().get(number) ?? none"
              [currentHit]="current()?.page === number ? current() : null"
              (drawn)="settled($event)"
            />
          }
        }
      </div>
    </div>
  `,
})
export class ReportPreviewComponent {
  readonly blob = input.required<Blob>();
  readonly systemUrl = input<SafeResourceUrl | null>(null);
  readonly allowSystemPreview = input(true);
  readonly label = input("Vista previa del informe PDF");
  readonly pdf = signal<LoadedPdf | null>(null);
  readonly pageCount = computed(() => this.pdf()?.document.numPages ?? 0);
  readonly numbers = computed(() =>
    Array.from({ length: this.pageCount() }, (_, index) => index + 1),
  );
  readonly pageNumber = signal(1);
  readonly zoom = signal(100);
  readonly fallback = signal(false);
  /** The first sheet has been drawn: from here on the document is readable. */
  readonly ready = signal(false);
  /** Pages in view or about to be. Only these hold a drawing. */
  readonly near = signal<ReadonlySet<number>>(new Set());
  readonly width = signal(0);
  readonly searching = signal(false);
  readonly query = signal("");
  /** Text of each page, read once the first search needs it. */
  private readonly texts = signal<readonly PageIndex[]>([]);
  readonly indexing = signal(false);
  readonly hits = computed<Hit[]>(() => {
    const query = this.query();
    if (!this.searching()) return [];
    return this.texts().flatMap((page) => findInPage(page, query));
  });
  readonly marks = computed(() => {
    const pages = new Map<number, Hit[]>();
    for (const hit of this.hits()) {
      const found = pages.get(hit.page);
      if (found) found.push(hit);
      else pages.set(hit.page, [hit]);
    }
    return pages;
  });
  private readonly chosen = signal(-1);
  readonly current = computed(() => this.hits()[this.chosen()] ?? null);
  readonly position = computed(() => (this.current() ? this.chosen() + 1 : 0));
  readonly unmatched = computed(
    () =>
      !this.indexing() &&
      !!this.texts().length &&
      this.query().trim().length > 1 &&
      !this.hits().length,
  );
  /** A scanned receipt is only an image. */
  readonly textless = computed(() =>
    this.texts().every(({ text }) => !text.trim()),
  );
  protected readonly none: readonly Hit[] = [];
  protected readonly mac = isMacPlatform();
  private readonly searchInput =
    viewChild<ElementRef<HTMLInputElement>>("searchInput");
  private readonly searchButton = viewChild("searchButton", {
    read: ElementRef<HTMLButtonElement>,
  });
  /** Where a new search starts: the page being read, not the first one. */
  private from = 1;
  private readonly changes = inject(ChangeDetectorRef);
  private readonly viewport =
    viewChild.required<ElementRef<HTMLDivElement>>("viewport");
  private readonly sheets =
    viewChild.required<ElementRef<HTMLDivElement>>("sheets");
  private readonly pages = viewChildren(ReportPageComponent);
  /** Reading position, relative to its page so it survives any change of size. */
  private anchor = { page: 1, x: 0, y: 0 };
  private measured = "";
  private jumped = { page: 0, top: 0 };
  private readonly destroy = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const scroller = this.viewport().nativeElement;
      const sheets = this.sheets().nativeElement;
      const observer = new ResizeObserver((entries) => {
        for (const { target, contentRect } of entries) {
          // A hidden tab measures zero. The last useful width is kept.
          if (target === scroller && contentRect.width > 0)
            this.width.set(Math.floor(contentRect.width));
          if (target === sheets) this.restore();
        }
      });
      observer.observe(scroller);
      observer.observe(sheets);
      this.destroy.onDestroy(() => {
        observer.disconnect();
        for (const page of this.pages()) page.release();
      });
    });

    effect((onCleanup) => {
      const pdf = this.pdf();
      this.texts.set([]);
      this.chosen.set(-1);
      if (!pdf || !this.searching()) return;
      let disposed = false;
      onCleanup(() => (disposed = true));
      this.indexing.set(true);
      void (async () => {
        for (const number of untracked(this.numbers)) {
          const page = await pdf.document.getPage(number);
          const { items } = await page.getTextContent();
          if (disposed) return;
          const runs = items.filter((item) => "str" in item);
          const index = indexPage(number, runs, page.getViewport({ scale: 1 }));
          this.texts.update((texts) => [...texts, index]);
        }
      })()
        .catch(() => {})
        .finally(() => {
          if (!disposed) this.indexing.set(false);
        });
    });
    // The first result from the reading position on, as soon as it is known.
    effect(() => {
      const hits = this.hits();
      const complete = !this.indexing();
      untracked(() => {
        if (this.chosen() >= 0 || !hits.length) return;
        const next = hits.findIndex(({ page }) => page >= this.from);
        if (next >= 0 || complete) this.choose(Math.max(next, 0));
      });
    });

    // Same frame as the change of size, before anything can move the reading.
    afterRenderEffect(() => {
      this.zoom();
      this.width();
      untracked(() => this.restore());
    });

    effect((onCleanup) => {
      const pages = this.pages();
      if (!pages.length) return;
      const numbers = new Map(
        pages.map((page) => [page.element as Element, page.number()]),
      );
      const observer = new IntersectionObserver(
        (entries) =>
          this.near.update((current) => {
            const next = new Set(current);
            for (const { target, isIntersecting } of entries) {
              const number = numbers.get(target)!;
              if (isIntersecting) next.add(number);
              else next.delete(number);
            }
            return next;
          }),
        { root: this.viewport().nativeElement, rootMargin: "100% 0px" },
      );
      for (const page of pages) observer.observe(page.element);
      onCleanup(() => observer.disconnect());
    });

    effect((onCleanup) => {
      const blob = this.blob();
      this.pdf.set(null);
      this.pageNumber.set(1);
      this.near.set(new Set());
      this.ready.set(false);
      this.fallback.set(false);
      this.anchor = { page: 1, x: 0, y: 0 };
      this.measured = "";
      this.jumped = { page: 0, top: 0 };
      let disposed = false;
      let task: PDFDocumentLoadingTask | undefined;
      onCleanup(() => {
        disposed = true;
        if (task) void task.destroy().catch(() => {});
      });
      void (async () => {
        const engine = await pdfEngine();
        if (disposed) return;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (disposed) {
          bytes.fill(0);
          return;
        }
        task = openPdf(engine, bytes, !this.allowSystemPreview());
        const loaded = await task.promise;
        const first = await loaded.getPage(1);
        if (disposed) return;
        const { width, height } = first.getViewport({ scale: 1 });
        this.viewport().nativeElement.scrollTo({ top: 0, left: 0 });
        this.pdf.set({ document: loaded, engine, sheet: { width, height } });
      })().catch(() => {
        if (!disposed) this.fallback.set(true);
      });
    });
  }

  /** A page that fails later says so in its place; the rest stays readable. */
  settled(drawn: boolean) {
    if (drawn) this.ready.set(true);
    else if (!this.ready()) this.fallback.set(true);
  }

  private size() {
    const { offsetWidth, offsetHeight } = this.sheets().nativeElement;
    return offsetHeight ? `${offsetWidth}x${offsetHeight}` : "";
  }

  /** Follows the reading: which page is on screen and at which point of it. */
  track() {
    const pages = this.pages();
    // After a change of size, restore() places the reading before following it.
    if (!pages.length || this.size() !== this.measured) return;
    const scroller = this.viewport().nativeElement;
    const { scrollTop, scrollLeft, clientHeight, scrollHeight } = scroller;
    const at = (line: number) => {
      let low = 0;
      let high = pages.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (pages[middle].element.offsetTop <= line) low = middle;
        else high = middle - 1;
      }
      return low;
    };
    const top = at(scrollTop);
    const { offsetTop, offsetWidth, offsetHeight } = pages[top].element;
    this.anchor = {
      page: top + 1,
      x: scrollLeft / offsetWidth,
      y: (scrollTop - offsetTop) / offsetHeight,
    };
    if (this.jumped.page && Math.abs(scrollTop - this.jumped.top) < 2)
      this.pageNumber.set(this.jumped.page);
    else {
      this.jumped.page = 0;
      const ended =
        scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2;
      this.pageNumber.set(
        ended ? pages.length : at(scrollTop + clientHeight / 2) + 1,
      );
    }
  }

  private restore() {
    const size = this.size();
    const page = this.pages()[this.anchor.page - 1]?.element;
    if (!size || !page || size === this.measured) return;
    const first = !this.measured;
    this.measured = size;
    if (first) return;
    const jumped = this.jumped.page;
    const scroller = this.viewport().nativeElement;
    scroller.scrollTo({
      top: page.offsetTop + this.anchor.y * page.offsetHeight,
      left: this.anchor.x * page.offsetWidth,
    });
    if (jumped) this.jumped.top = scroller.scrollTop;
  }

  goToPage(value: number) {
    const page = this.pages()[value - 1]?.element;
    if (!page) return;
    const scroller = this.viewport().nativeElement;
    scroller.scrollTo({
      top: value === 1 ? 0 : page.offsetTop - 16,
      left: 0,
    });
    // The last pages may not reach the top. The chosen one is still the current.
    this.jumped = { page: value, top: scroller.scrollTop };
    this.track();
  }

  shortcut(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.shiftKey ||
      !(this.mac ? event.metaKey : event.ctrlKey) ||
      event.key.toLowerCase() !== "f" ||
      !this.ready() ||
      this.fallback() ||
      !this.viewport().nativeElement.offsetParent
    )
      return;
    event.preventDefault();
    this.openSearch();
  }

  openSearch() {
    if (!this.searching()) this.from = this.pageNumber();
    this.searching.set(true);
    // The field is there before the next key, so no letter is lost.
    this.changes.detectChanges();
    this.searchInput()?.nativeElement.select();
  }

  closeSearch() {
    this.searching.set(false);
    this.changes.detectChanges();
    this.searchButton()?.nativeElement.focus();
  }

  search(query: string) {
    if (this.current()) this.from = this.current()!.page;
    this.chosen.set(-1);
    this.query.set(query);
  }

  searchKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      this.step(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      // The dialog that holds the document stays open.
      event.preventDefault();
      event.stopPropagation();
      this.closeSearch();
    }
  }

  step(by: 1 | -1) {
    const total = this.hits().length;
    if (total) this.choose((this.chosen() + by + total) % total);
  }

  private choose(index: number) {
    this.chosen.set(index);
    const hit = this.hits()[index];
    const page = this.pages()[hit.page - 1]?.element;
    if (!page) return;
    const scroller = this.viewport().nativeElement;
    const top = page.offsetTop + hit.y * page.offsetHeight;
    const left = page.offsetLeft + hit.x * page.offsetWidth;
    const { scrollTop, scrollLeft, clientHeight, clientWidth } = scroller;
    // The reading only moves when the result is out of sight.
    const seen = top > scrollTop + 24 && top < scrollTop + clientHeight * 0.75;
    const across = left >= scrollLeft && left < scrollLeft + clientWidth * 0.8;
    if (seen && across) return;
    this.jumped.page = 0;
    scroller.scrollTo({
      top: seen ? scrollTop : top - clientHeight * 0.35,
      left: across ? scrollLeft : left - clientWidth * 0.25,
    });
    this.track();
  }

  jump(event: Event, field: HTMLInputElement) {
    event.preventDefault();
    if (Number.isInteger(field.valueAsNumber))
      this.goToPage(field.valueAsNumber);
    field.value = String(this.pageNumber());
  }

  setZoom(value: number) {
    if (value < 100 || value > 200 || value === this.zoom()) return;
    this.zoom.set(value);
  }
}
