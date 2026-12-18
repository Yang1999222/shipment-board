import { boardFetch } from "./boardFetch.ts";
export type SourceImportResult = {
  ok: boolean;
  message?: string;
  source?: string;
  received?: number;
  inserted?: number;
  duplicates?: number;
  processed?: number;
  actions?: { action: string; sourceRecordId?: string; classification?: string | null }[];
};

export async function importSourceTexts(input: {
  text?: string;
  subject?: string;
  items?: { subject?: string; text: string }[];
  process?: boolean;
  split?: boolean;
}): Promise<SourceImportResult> {
  const res = await boardFetch("/api/source-records", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: input.text,
      subject: input.subject,
      items: input.items,
      process: input.process ?? true,
      split: input.split ?? true,
    }),
  });
  const raw = await res.text();
  let data: SourceImportResult;
  try {
    data = JSON.parse(raw) as SourceImportResult;
  } catch {
    return {
      ok: false,
      message: `导入接口异常：HTTP ${res.status}${raw ? ` · ${raw.slice(0, 120)}` : ""}`,
    };
  }
  return data;
}
