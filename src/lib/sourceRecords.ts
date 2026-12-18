const STORAGE_KEY = "wuliu-source-records-v1";

export type LocalSourceRecord = {
  id: string;
  kind: "paste" | "track_api" | "manual";
  receivedAt: string;
  rawText: string;
  processStatus: "pending" | "processed" | "ignored";
  processResult?: unknown;
};

function readAll(): LocalSourceRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LocalSourceRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(list: LocalSourceRecord[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function savePasteSource(
  rawText: string,
  processResult?: unknown,
): LocalSourceRecord {
  const record: LocalSourceRecord = {
    id: `src-${crypto.randomUUID()}`,
    kind: "paste",
    receivedAt: new Date().toISOString(),
    rawText,
    processStatus: "processed",
    processResult,
  };
  writeAll([record, ...readAll()].slice(0, 200));
  return record;
}

export function listSourceRecords(): LocalSourceRecord[] {
  return readAll();
}
