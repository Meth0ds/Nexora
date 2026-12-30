import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
} from "@angular/core";
import { call, currentBookSession } from "./api";
import type { MovementAttachment } from "./movement-attachment";
import { openPdf, pdfEngine } from "./pdf-engine";
import { Icon } from "./ui";

const width = 480;
const height = 360;
/** One receipt at a time: ten photographs at once would freeze the detail. */
let queue: Promise<unknown> = Promise.resolve();

/** The top of a receipt, where it says who issued it. */
@Component({
  selector: "nx-attachment-thumbnail",
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "aria-hidden": "true", "[class.drawn]": "state() === 'drawn'" },
  template: `
    @if (state() !== "drawn") {
      <nx-icon name="file" [class.waiting]="state() === 'waiting'" />
    }
    @if (pages() > 1) {
      <span class="pages">{{ pages() }} págs.</span>
    }
  `,
  styles: `
    :host {
      display: grid;
      place-items: center;
      position: relative;
      overflow: hidden;
      aspect-ratio: 4 / 3;
      background: var(--mat-sys-surface-container-high);
      color: var(--muted);
    }
    :host(.drawn) {
      background: white;
    }
    nx-icon {
      inline-size: 28px;
      block-size: 28px;
    }
    .pages {
      position: absolute;
      inset: auto auto 6px 6px;
      padding: 1px 7px;
      border-radius: 999px;
      background: #0b2a3cd9;
      color: #fff;
      font: var(--mat-sys-label-small);
    }
    @media (prefers-reduced-motion: no-preference) {
      .waiting {
        animation: waiting 1.1s ease-in-out infinite alternate;
      }
    }
    @keyframes waiting {
      to {
        opacity: 0.35;
      }
    }
  `,
})
export class AttachmentThumbnailComponent {
  readonly item = input.required<MovementAttachment>();
  protected readonly state = signal<"waiting" | "drawn" | "failed">("waiting");
  protected readonly pages = signal(0);
  private readonly element =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly destroy = inject(DestroyRef);
  private readonly session = currentBookSession();
  private canvas?: HTMLCanvasElement;

  constructor() {
    afterNextRender(() => {
      const observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        queue = queue.then(() => this.draw());
      });
      observer.observe(this.element);
      this.destroy.onDestroy(() => {
        observer.disconnect();
        if (this.canvas) this.canvas.width = this.canvas.height = 0;
      });
    });
  }

  private active() {
    return !this.destroy.destroyed && currentBookSession() === this.session;
  }

  private async draw() {
    if (!this.active()) return;
    try {
      const { id, mime } = this.item();
      const bytes = new Uint8Array(
        await call<ArrayBuffer>("attachment_bytes", { id }),
      );
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      try {
        if (!this.active()) return;
        if (mime === "application/pdf") await this.drawPdf(canvas, bytes);
        else await this.drawImage(canvas, bytes, mime);
      } finally {
        // PDF.js may have moved the bytes to its worker.
        if (bytes.length) bytes.fill(0);
      }
      if (!this.active()) {
        canvas.width = canvas.height = 0;
        return;
      }
      this.canvas = canvas;
      this.element.prepend(canvas);
      this.state.set("drawn");
    } catch {
      // The receipt itself explains any problem when it is opened.
      if (this.active()) this.state.set("failed");
    }
  }

  private async drawImage(
    canvas: HTMLCanvasElement,
    bytes: Uint8Array<ArrayBuffer>,
    type: string,
  ) {
    const image = new Image();
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    try {
      image.src = url;
      await image.decode();
      const { naturalWidth, naturalHeight } = image;
      const scale = Math.max(width / naturalWidth, height / naturalHeight);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "white";
      context.fillRect(0, 0, width, height);
      context.imageSmoothingQuality = "high";
      context.drawImage(
        image,
        (width - naturalWidth * scale) / 2,
        0,
        naturalWidth * scale,
        naturalHeight * scale,
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private async drawPdf(canvas: HTMLCanvasElement, bytes: Uint8Array) {
    const task = openPdf(await pdfEngine(), bytes, true);
    try {
      const document = await task.promise;
      const page = await document.getPage(1);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.max(width / natural.width, height / natural.height);
      await page.render({
        canvas,
        viewport: page.getViewport({
          scale,
          offsetX: (width - natural.width * scale) / 2,
        }),
      }).promise;
      if (this.active()) this.pages.set(document.numPages);
    } finally {
      await task.destroy().catch(() => {});
    }
  }
}
