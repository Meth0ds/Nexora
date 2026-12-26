import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
  ViewEncapsulation,
} from "@angular/core";
import { SafeResourceUrl } from "@angular/platform-browser";
import { MatButtonModule } from "@angular/material/button";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from "pdfjs-dist";
import { Icon } from "./ui";

type PdfEngine = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

@Component({
  selector: "nx-report-preview",
  imports: [MatButtonModule, MatProgressBarModule, MatTooltipModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrl: "./report-preview.component.scss",
  host: { role: "region", "[attr.aria-label]": "label()" },
  template: `
    @if (pdf() && !fallback()) {
      <div
        class="report-preview-controls"
        role="group"
        aria-label="Controles de la vista previa"
      >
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
      aria-label="Contenido de la página"
    >
      @if (drawing() || !pdf()) {
        <div class="report-preview-loading">
          <mat-progress-bar
            mode="indeterminate"
            aria-label="Cargando la página del PDF"
          />
        </div>
      }
      <div
        class="report-preview-paper"
        [hidden]="!pdf()"
        [class.redrawing]="drawing()"
      >
        <canvas #canvas aria-hidden="true"></canvas>
        <div #textLayer class="report-preview-text"></div>
      </div>
    </div>
  `,
})
export class ReportPreviewComponent {
  readonly blob = input.required<Blob>();
  readonly systemUrl = input<SafeResourceUrl | null>(null);
  readonly allowSystemPreview = input(true);
  readonly label = input("Vista previa del informe PDF");
  readonly pdf = signal<{
    document: PDFDocumentProxy;
    engine: PdfEngine;
  } | null>(null);
  readonly pageCount = computed(() => this.pdf()?.document.numPages ?? 0);
  readonly pageNumber = signal(1);
  readonly zoom = signal(100);
  readonly fallback = signal(false);
  readonly drawing = signal(true);
  private readonly width = signal(0);
  private readonly viewport =
    viewChild.required<ElementRef<HTMLDivElement>>("viewport");
  private readonly canvas =
    viewChild.required<ElementRef<HTMLCanvasElement>>("canvas");
  private readonly textLayer =
    viewChild.required<ElementRef<HTMLDivElement>>("textLayer");
  private readonly destroy = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const observer = new ResizeObserver(([entry]) => {
        this.width.set(Math.floor(entry.contentRect.width));
      });
      const canvas = this.canvas().nativeElement;
      const text = this.textLayer().nativeElement;
      observer.observe(this.viewport().nativeElement);
      this.destroy.onDestroy(() => {
        observer.disconnect();
        canvas.width = canvas.height = 0;
        text.replaceChildren();
      });
    });

    effect((onCleanup) => {
      const blob = this.blob();
      this.pdf.set(null);
      this.pageNumber.set(1);
      this.fallback.set(false);
      let disposed = false;
      let task: PDFDocumentLoadingTask | undefined;
      onCleanup(() => {
        disposed = true;
        if (task) void task.destroy().catch(() => {});
      });
      void (async () => {
        const engine = await import("pdfjs-dist/legacy/build/pdf.mjs");
        if (disposed) return;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (disposed) {
          bytes.fill(0);
          return;
        }
        engine.GlobalWorkerOptions.workerSrc =
          "/pdf-preview/pdf.worker.min.mjs";
        task = engine.getDocument({
          data: bytes,
          disableFontFace: true,
          disableWorkerRendering: true,
          standardFontDataUrl: new URL(
            "/pdf-preview/standard-fonts/",
            document.baseURI,
          ).href,
          useWasm: false,
          ...(this.allowSystemPreview() ? {} : { maxImageSize: 16_000_000 }),
        });
        const loaded = await task.promise;
        if (disposed) return;
        this.pdf.set({ document: loaded, engine });
      })().catch(() => {
        if (!disposed) this.fallback.set(true);
      });
    });

    effect((onCleanup) => {
      const pdf = this.pdf();
      const pageNumber = this.pageNumber();
      const width = this.width();
      const zoom = this.zoom();
      if (!pdf || !width || this.fallback()) return;
      const { document, engine } = pdf;
      const canvas = this.canvas().nativeElement;
      const container = this.textLayer().nativeElement;
      const scroller = this.viewport().nativeElement;
      this.drawing.set(true);
      let disposed = false;
      let painting: RenderTask | undefined;
      let text: TextLayer | undefined;
      let renderedPage: PDFPageProxy | undefined;
      onCleanup(() => {
        disposed = true;
        painting?.cancel();
        text?.cancel();
        if (this.pageNumber() !== pageNumber) renderedPage?.cleanup();
      });
      void (async () => {
        const page = await document.getPage(pageNumber);
        if (disposed) return;
        renderedPage = page;
        const natural = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: (Math.min(width / natural.width, 4 / 3) * zoom) / 100,
        });
        const pixelRatio = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(5_000_000 / (viewport.width * viewport.height)),
        );
        const oldWidth = parseFloat(canvas.style.width);
        const scale = oldWidth > 0 ? viewport.width / oldWidth : 1;
        const { scrollLeft, scrollTop } = scroller;
        canvas.width = Math.ceil(viewport.width * pixelRatio);
        canvas.height = Math.ceil(viewport.height * pixelRatio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        container.replaceChildren();
        scroller.scrollTo({ left: scrollLeft * scale, top: scrollTop * scale });
        container.style.setProperty(
          "--total-scale-factor",
          String(viewport.scale * viewport.userUnit),
        );
        painting = page.render({
          canvas,
          viewport,
          transform: [pixelRatio, 0, 0, pixelRatio, 0, 0],
        });
        text = new engine.TextLayer({
          textContentSource: page.streamTextContent(),
          container,
          viewport,
        });
        await Promise.all([painting.promise, text.render()]);
        if (!disposed) this.drawing.set(false);
      })().catch(() => {
        if (!disposed) this.fallback.set(true);
      });
    });
  }

  goToPage(value: number) {
    if (value < 1 || value > this.pageCount() || value === this.pageNumber())
      return;
    this.viewport().nativeElement.scrollTo({ top: 0, left: 0 });
    this.drawing.set(true);
    this.pageNumber.set(value);
  }

  jump(event: Event, field: HTMLInputElement) {
    event.preventDefault();
    if (Number.isInteger(field.valueAsNumber))
      this.goToPage(field.valueAsNumber);
    field.value = String(this.pageNumber());
  }

  setZoom(value: number) {
    if (value < 100 || value > 200 || value === this.zoom()) return;
    this.drawing.set(true);
    this.zoom.set(value);
  }
}
