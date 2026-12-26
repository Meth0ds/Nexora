import { api, usePagedLedger } from "./api";
import { errorText } from "./ipc-error";
import type { Book, LedgerOpen, Query } from "./types";

export type BookReadResult = "applied" | "failed" | "superseded";

interface BookRead {
  id: number;
  query: Query;
  finish: (result: BookReadResult) => void;
  request?: string;
}

interface ReadEvents {
  newest?: () => boolean;
  apply: (book: Book | LedgerOpen, query: Query) => void;
  loading: (loading: boolean) => void;
  error: (message: string) => void;
}

/** Serializes reads and keeps a superseded request from publishing its result. */
export class BookReadQueue {
  revision = 0;
  private readContext = 0;
  private activeRead?: BookRead;
  private pendingRead?: BookRead;
  private latestRead?: Promise<BookReadResult>;
  private paging = usePagedLedger;

  constructor(private readonly events: ReadEvents) {}

  request(requested: Query): Promise<BookReadResult> {
    this.cancelActiveRead();
    const id = ++this.revision;
    this.events.loading(true);
    this.events.error("");
    const read = new Promise<BookReadResult>((finish) => {
      this.pendingRead?.finish("superseded");
      this.pendingRead = { id, query: requested, finish };
    });
    this.latestRead = read;
    void this.readNext();
    return read;
  }
  async refresh(query: () => Query): Promise<BookReadResult> {
    const context = this.readContext;
    let read = this.request(query());
    let result = await read;
    while (
      result === "superseded" &&
      context === this.readContext &&
      this.latestRead &&
      this.latestRead !== read
    ) {
      read = this.latestRead;
      result = await read;
    }
    return context === this.readContext ? result : "superseded";
  }
  private async readNext() {
    const read = this.pendingRead;
    if (this.activeRead || !read) return;
    const { id, query: requested, finish } = read;
    this.pendingRead = undefined;
    if (id !== this.revision) {
      finish("superseded");
      return;
    }
    this.activeRead = read;
    let result: BookReadResult = "superseded";
    try {
      const readBook = await this.requestBook(read);
      if (id === this.revision) {
        this.events.apply(readBook, requested);
        result = "applied";
      }
    } catch (e) {
      if (id === this.revision) {
        this.events.error(errorText(e));
        result = "failed";
      }
    } finally {
      if (id === this.revision) this.events.loading(false);
      finish(result);
      if (this.activeRead === read) {
        this.activeRead = undefined;
        void this.readNext();
      }
    }
  }

  private async requestBook(read: BookRead): Promise<Book | LedgerOpen> {
    const query = read.query;
    if (this.paging) {
      try {
        read.request = crypto.randomUUID();
        return await api.openLedger(
          query,
          read.request,
          this.events.newest?.(),
        );
      } catch (error) {
        // Demo integrations and older desktop bridges can lack the new command.
        if (
          !/\b(open_ledger\b.*(?:not found|unknown|unsupported)|(?:unknown|unexpected|unsupported|comando inesperado).*\bopen_ledger\b)/i.test(
            errorText(error),
          )
        )
          throw error;
        this.paging = false;
      }
    }
    return api.book(query);
  }

  discard() {
    ++this.revision;
    ++this.readContext;
    this.cancelActiveRead();
    this.activeRead?.finish("superseded");
    this.activeRead = undefined;
    this.pendingRead?.finish("superseded");
    this.pendingRead = undefined;
    this.latestRead = undefined;
  }
  private cancelActiveRead() {
    const request = this.activeRead?.request;
    if (request) void api.cancelBookJob(request).catch(() => undefined);
  }
  invalidate() {
    ++this.revision;
  }
}
