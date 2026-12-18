import { boardFetch } from "./boardFetch.ts";
import { dateTimeFormat } from "./intlCache.ts";

export type LedgerExportResult =
  | { ok: true; filename: string; bytes: number }
  | { ok: false; message: string };

/** Asia/Shanghai-friendly stamp for download filenames. */
export function ledgerExportFilename(now = new Date()): string {
  const parts = dateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value || "00";
  return `ledger-export-${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}.json`;
}

export function triggerJsonDownload(
  filename: string,
  payload: unknown,
): number {
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return blob.size;
}

/** Fetch consistent ledger JSON and save as a file in the browser. */
export async function downloadLedgerExport(): Promise<LedgerExportResult> {
  try {
    const res = await boardFetch("/api/ledger/export", { cache: "no-store" });
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      backup?: unknown;
    };
    if (!res.ok || !data.ok || data.backup == null) {
      return {
        ok: false,
        message:
          data.message ||
          (res.status === 429
            ? "导出过于频繁，请稍后再试"
            : `导出失败（HTTP ${res.status}）`),
      };
    }
    const filename = ledgerExportFilename();
    const bytes = triggerJsonDownload(filename, data.backup);
    return { ok: true, filename, bytes };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
