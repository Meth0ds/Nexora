import { api, call, callBinary, currentBookSession, exportPath } from "./api";
import { pagedCsv } from "./report-csv";
import { pagedWorkbook } from "./report-workbook";
import type { PreparedReport } from "./reports.service";

const EXCEL_ROWS = 1_048_576;
const BLOCK_ROWS = 500;

export async function savePagedReport(
  report: PreparedReport,
  filename: string,
  format: "csv" | "xlsx",
  session: string | null,
  signal?: AbortSignal,
  onSaving?: () => void,
): Promise<boolean> {
  const pages = report.pages;
  if (!pages) throw new Error("Vuelve a preparar el informe.");
  signal?.throwIfAborted();
  const path = await exportPath(filename, session);
  if (!path) return false;
  const checkSession = () => {
    signal?.throwIfAborted();
    if (session !== currentBookSession())
      throw new Error("Se cerró la sesión antes de guardar el documento.");
  };
  checkSession();
  const token = await call<string>("begin_stream_export", {
    id: pages.id,
    path,
    format,
  });
  let committed = false;
  const read = async (index: number) => {
    checkSession();
    const entries = await api.reportPage(pages.id, index);
    checkSession();
    return entries;
  };
  try {
    if (format === "csv") {
      for await (const bytes of pagedCsv(
        report.snapshot,
        report.options,
        pages.chunks,
        read,
      )) {
        try {
          checkSession();
          await callBinary("write_csv_block", bytes, {
            "x-nexora-export": token,
            ...(session ? { "x-nexora-session": session } : {}),
          });
        } finally {
          bytes.fill(0);
        }
      }
    } else {
      for (const { plan, rows } of pagedWorkbook(
        report.snapshot,
        report.options,
        pages.count,
        pages.chunks,
        read,
      )) {
        checkSession();
        await call("begin_xlsx_sheet", { token, plan });
        let sheet = 1;
        let rowCount = plan.preamble.length;
        let block: (string | number)[][] = [];
        const flush = async () => {
          if (!block.length) return;
          checkSession();
          await call("write_xlsx_rows", { token, rows: block });
          block = [];
        };
        for await (const row of rows) {
          if (rowCount === EXCEL_ROWS) {
            await flush();
            checkSession();
            await call("begin_xlsx_sheet", {
              token,
              plan: { ...plan, name: `${plan.name} ${++sheet}` },
            });
            rowCount = plan.preamble.length;
          }
          rowCount++;
          block.push(row);
          if (block.length === BLOCK_ROWS) await flush();
        }
        await flush();
      }
    }
    checkSession();
    onSaving?.();
    await call("finish_stream_export", { token, commit: true });
    committed = true;
    return true;
  } finally {
    if (!committed && session === currentBookSession())
      await call("finish_stream_export", { token, commit: false }).catch(
        () => undefined,
      );
  }
}
