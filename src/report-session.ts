import { signal } from "@angular/core";
import type { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { currentBookSession } from "./api";
import type { PreparedReport, ReportsService } from "./reports.service";

/** The dialog owns one snapshot and its PDF URL until replacement or close. */
export class ReportSession {
  readonly book = currentBookSession();
  readonly report = signal<PreparedReport | null>(null);
  readonly safeUrl = signal<SafeResourceUrl | null>(null);
  readonly closing = signal(false);
  readonly exporting = signal(false);
  readonly error = signal("");
  readonly errorTitle = signal("No se ha preparado el informe");
  private objectUrl = "";
  private disposed = false;

  constructor(
    private readonly service: Pick<ReportsService, "release">,
    private readonly sanitizer: Pick<
      DomSanitizer,
      "bypassSecurityTrustResourceUrl"
    >,
  ) {}

  get url() {
    return this.objectUrl;
  }
  get active() {
    return !this.disposed && this.book === currentBookSession();
  }

  showPdf(report: PreparedReport, blob: Blob) {
    this.objectUrl = URL.createObjectURL(blob);
    this.safeUrl.set(
      this.sanitizer.bypassSecurityTrustResourceUrl(this.objectUrl),
    );
    this.report.set({ ...report, blob });
  }

  // A preparation can finish after disposal. Release it only in its original book.
  release(report: PreparedReport | null) {
    if (report?.pages && this.book === currentBookSession())
      void this.service.release(report).catch(() => undefined);
  }

  clear() {
    this.release(this.report());
    this.report.set(null);
    this.safeUrl.set(null);
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = "";
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
  }
}
