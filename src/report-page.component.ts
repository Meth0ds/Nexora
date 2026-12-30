import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import type { PdfEngine } from "./pdf-engine";
import type { Hit } from "./pdf-search";
import type {
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from "pdfjs-dist";

export interface LoadedPdf {
  document: PDFDocumentProxy;
  engine: PdfEngine;
  /** Size of the first page, reserved for the others until each one loads. */
  sheet: { width: number; height: number };
}

/** One sheet of the document. It keeps its place and is only drawn when near. */
@Component({
  selector: "nx-report-page",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: "report-preview-paper",
    role: "group",
    "[attr.aria-label]": "'Página ' + number() + ' de ' + count()",
    "[style.inline-size.px]": "size().width",
    "[style.block-size.px]": "size().height",
  },
  template: `
    <div #sheet></div>
    @if (failed()) {
      <p>No se pudo mostrar esta página. Puedes guardar una copia del PDF.</p>
    }
  `,
})
export class ReportPageComponent {
  readonly pdf = input.required<LoadedPdf>();
  readonly number = input.required<number>();
  readonly count = input.required<number>();
  readonly width = input.required<number>();
  readonly zoom = input.required<number>();
  readonly near = input.required<boolean>();
  readonly hits = input<readonly Hit[]>([]);
  readonly currentHit = input<Hit | null>(null);
  readonly drawn = output<boolean>();
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly failed = signal(false);
  private readonly natural = signal<LoadedPdf["sheet"] | null>(null);
  private readonly sheet = viewChild.required<ElementRef<HTMLElement>>("sheet");
  /** Positioned text of the current drawing, in the order of its runs. */
  private readonly runs = signal<readonly HTMLElement[]>([]);
  readonly size = computed(() => {
    const { width, height } = this.natural() ?? this.pdf().sheet;
    const scale = this.scale(width);
    return { width: width * scale, height: height * scale };
  });

  constructor() {
    // Leaving the reading area frees the bitmap, however long the document is.
    effect(() => {
      if (!this.near()) this.release();
    });
    effect(() => {
      const runs = this.runs();
      const hits = this.hits();
      const current = this.currentHit();
      if (runs.length) this.mark(runs, hits, current);
    });
    effect((onCleanup) => {
      const { document, engine } = this.pdf();
      const number = this.number();
      const available = this.width();
      const zoom = this.zoom();
      if (!this.near() || !available) return;
      let disposed = false;
      let page: PDFPageProxy | undefined;
      let painting: RenderTask | undefined;
      let text: TextLayer | undefined;
      const canvas = window.document.createElement("canvas");
      onCleanup(() => {
        disposed = true;
        painting?.cancel();
        text?.cancel();
        if (!canvas.isConnected) canvas.width = canvas.height = 0;
      });
      void (async () => {
        page = await document.getPage(number);
        if (disposed) return;
        const { width, height } = page.getViewport({ scale: 1 });
        const { sheet } = this.pdf();
        if (width !== sheet.width || height !== sheet.height)
          this.natural.set({ width, height });
        const viewport = page.getViewport({
          scale: this.scale(width, available, zoom),
        });
        const pixelRatio = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(5_000_000 / (viewport.width * viewport.height)),
        );
        canvas.setAttribute("aria-hidden", "true");
        canvas.width = Math.ceil(viewport.width * pixelRatio);
        canvas.height = Math.ceil(viewport.height * pixelRatio);
        const container = window.document.createElement("div");
        container.className = "report-preview-text";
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
        if (disposed) return;
        // The previous drawing stays, stretched, until the new one is complete.
        this.release();
        this.sheet().nativeElement.replaceChildren(canvas, container);
        this.runs.set(text.textDivs);
        this.failed.set(false);
        this.drawn.emit(true);
        page.cleanup();
      })().catch(() => {
        if (disposed) return;
        this.release();
        this.failed.set(true);
        this.drawn.emit(false);
      });
    });
  }

  private scale(width: number, available = this.width(), zoom = this.zoom()) {
    return (Math.min(available / width, 4 / 3) * zoom) / 100;
  }

  /** Paints the results as strokes of a marker, under the selectable text. */
  private mark(
    runs: readonly HTMLElement[],
    hits: readonly Hit[],
    current: Hit | null,
  ) {
    const sheet = this.sheet().nativeElement;
    sheet.querySelector(".report-preview-marks")?.remove();
    if (!hits.length) return;
    const page = sheet.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.className = "report-preview-marks";
    const range = document.createRange();
    for (const hit of hits)
      for (const { run, from, to } of hit.parts) {
        const text = runs[run]?.firstChild;
        if (!(text instanceof Text)) continue;
        range.setStart(text, Math.min(from, text.length));
        range.setEnd(text, Math.min(to, text.length));
        const box = range.getBoundingClientRect();
        if (!box.width) continue;
        const mark = document.createElement("i");
        if (hit === current) mark.className = "current";
        // Fractions of the sheet follow it when the zoom stretches it.
        mark.style.left = `${((box.left - page.left) / page.width) * 100}%`;
        mark.style.top = `${((box.top - page.top) / page.height) * 100}%`;
        mark.style.width = `${(box.width / page.width) * 100}%`;
        mark.style.height = `${(box.height / page.height) * 100}%`;
        layer.append(mark);
      }
    sheet.querySelector("canvas")?.after(layer);
  }

  release() {
    this.runs.set([]);
    const sheet = this.sheet().nativeElement;
    // Safari keeps the memory of a removed canvas until it is resized.
    for (const canvas of sheet.querySelectorAll("canvas"))
      canvas.width = canvas.height = 0;
    sheet.replaceChildren();
  }
}
