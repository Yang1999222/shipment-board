/** mailIngest · manualImport (split from server/services/mailIngest.ts). */
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { processSourceRecord } from "./process.ts";
import { settleReviews } from "./reviewSweep.ts";
import { upsertSourceRecord } from "./sourceStore.ts";

/** Split pasted import text into blocks (`---` or blank-line gaps). */
export function splitImportBlocks(raw: string): string[] {
  return String(raw || "")
    .split(/\n-{3,}\n|\n{3,}/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

function hashExternalId(parts: string[]): string {
  return createHash("sha256")
    .update(parts.join("\n"))
    .digest("hex")
    .slice(0, 32);
}

function inferSubjectAndBody(
  text: string,
  subject?: string | null,
): { subject: string; body: string } {
  const trimmed = text.trim();
  if (subject && subject.trim()) {
    return { subject: subject.trim(), body: trimmed };
  }
  const lines = trimmed.split(/\n/);
  const first = (lines[0] || "").trim();
  if (first && first.length <= 120 && lines.length > 1) {
    return { subject: first, body: lines.slice(1).join("\n").trim() || first };
  }
  return {
    subject: first.slice(0, 80) || "手动导入",
    body: trimmed,
  };
}

export type ManualImportItem = {
  subject?: string | null;
  text: string;
  from?: string | null;
  externalId?: string | null;
};

/**
 * Manual import into source_records (MVP POST /api/source-records).
 * Same classify → process path as mail sync; dedupes by content hash.
 */
export async function importManualSources(
  db: AppDb,
  opts: {
    items: ManualImportItem[];
    process?: boolean;
    actor?: string;
  },
) {
  const items = (opts.items || [])
    .map((it) => ({
      ...it,
      text: String(it.text || "").trim(),
    }))
    .filter((it) => it.text.length >= 4)
    .slice(0, 50);

  if (!items.length) {
    return {
      ok: false as const,
      message: "没有可导入的文本（至少 4 个字符）",
    };
  }

  let inserted = 0;
  let duplicates = 0;
  let processed = 0;
  const actions: {
    action: string;
    sourceRecordId?: string;
    classification?: string | null;
  }[] = [];
  const insertedIds: string[] = [];

  for (const item of items) {
    const { subject, body } = inferSubjectAndBody(item.text, item.subject);
    const externalId =
      (item.externalId && String(item.externalId).trim()) ||
      hashExternalId([subject, body, item.from || ""]);
    const write = await upsertSourceRecord(db, {
      source: "manual",
      externalId,
      receivedAt: new Date(),
      subject,
      rawText: body,
      sender: item.from || undefined,
    });
    if (write.inserted) {
      inserted += 1;
      insertedIds.push(write.record.id);
      actions.push({
        action: "inserted",
        sourceRecordId: write.record.id,
        classification: write.record.classification,
      });
    } else {
      duplicates += 1;
      actions.push({ action: "duplicate" });
    }
  }

  if (opts.process !== false) {
    for (const id of insertedIds) {
      const result = await processSourceRecord(db, id);
      if (result.ok) {
        processed += 1;
        actions.push({
          action: result.action,
          sourceRecordId: id,
        });
      }
    }
    if (processed) await settleReviews(db).catch(() => 0);
  }

  await db.insert(auditLogs).values({
    actor: opts.actor || "manual_import",
    action: "source.import",
    objectType: "source_records",
    summary: `手动导入 items=${items.length} inserted=${inserted} dup=${duplicates} processed=${processed}`,
    diff: { inserted, duplicates, processed, count: items.length },
  });

  return {
    ok: true as const,
    source: "manual" as const,
    received: items.length,
    inserted,
    duplicates,
    processed,
    actions,
  };
}

void sql;
