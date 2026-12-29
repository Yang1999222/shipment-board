/** mailIngest · sourceStore (split from server/services/mailIngest.ts). */
import { isActionableMailClassification } from "../../../src/domain/classify.ts";
import type { MailClassification } from "../../../src/domain/types.ts";
import { buildDedupeKey } from "../../../src/domain/mergeKey.ts";
import { MAIL_TEXT_MAX, mailBody } from "../../../shared/domain/mailBody.ts";
import { MAIL_SOURCES } from "../../../shared/domain/mailSources.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, sourceRecords } from "../../db/schema.ts";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, lt, ne, notInArray, sql } from "drizzle-orm";
import { classifySourceMail } from "./config.ts";
import { processSourceRecord } from "./process.ts";
import { ruleOf } from "./senderRules.ts";

function errorLooksUnique(err: unknown): boolean {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur; i += 1) {
    if (cur instanceof Error) {
      parts.push(cur.message);
      const code = (cur as Error & { code?: string }).code;
      if (code) parts.push(String(code));
      cur = cur.cause;
      continue;
    }
    if (typeof cur === "object" && cur !== null) {
      const obj = cur as { message?: string; code?: string; cause?: unknown };
      if (obj.message) parts.push(obj.message);
      if (obj.code) parts.push(String(obj.code));
      cur = obj.cause;
      continue;
    }
    parts.push(String(cur));
    break;
  }
  return /unique|duplicate|23505|source_records_dedupe/i.test(parts.join(" "));
}

/** Postgres text cannot hold NUL (0x00); badly encoded mail sometimes has it. */
export function stripNul(text: string): string {
  return text.includes("\u0000") ? text.split("\u0000").join("") : text;
}

/** 标题的指纹：满 90 天清掉标题以后，还认得出是不是同一封 */
export const subjectPrint = (subject: string | null | undefined): string => createHash("sha256").update(subject || "").digest("hex").slice(0, 16);

/** 太长的先去掉排版再截，不然存下来的可能全是样式 */
export const storedText = (raw: string) => (raw.length > MAIL_TEXT_MAX ? mailBody(raw, MAIL_TEXT_MAX) : raw);

const AMAZON_ORDER_NO = /(?<![\d-])\d{3}-\d{7}-\d{7}(?![\d-])/;

/**
 * 要不要留邮件正文。物流邮件留；付款邮件和带亚马逊订单号的邮件也留——补全商品名
 * （productFromMail）按订单号在正文里找。其余的（验证码、广告）不留。
 */
export function keepsMailBody(classification: MailClassification, subject?: string | null, body?: string | null): boolean {
  return (
    isActionableMailClassification(classification) ||
    classification === "payment" ||
    AMAZON_ORDER_NO.test(`${subject || ""}\n${body || ""}`)
  );
}

/**
 * 同一封信从另一个邮箱进来过（抄送给两个邮箱，或两个邮箱之间自动转发）：编号一样、
 * 标题也一样才算。标题不同的当成另一封：就算真是同一封，后面按订单号和运单号对，
 * 也只会更新同一单。没有 Message-ID 的信，再和旧版本存的 uid-N 对一下标题和时间。
 */
async function sameMailElsewhere(
  db: AppDb,
  input: { source: string; externalId: string; subject: string; receivedAt: Date; legacyId?: string },
): Promise<boolean> {
  if (!MAIL_SOURCES.includes(input.source)) return false;
  const subject = input.subject || null;
  // 按 dedupeKey 查，走唯一索引；每个来源一个键
  const keys = MAIL_SOURCES.map((s) => buildDedupeKey(s, input.externalId)).filter((k): k is string => Boolean(k));
  const legacy = input.legacyId ? buildDedupeKey(input.source, input.legacyId) : null;
  const rows = await db
    .select({ key: sourceRecords.dedupeKey, subject: sourceRecords.subject, receivedAt: sourceRecords.receivedAt, print: sql<string | null>`${sourceRecords.processResult}->>'subjectPrint'` })
    .from(sourceRecords)
    .where(inArray(sourceRecords.dedupeKey, legacy ? [...keys, legacy] : keys));
  return rows.some(
    // 标题清掉了的，和清之前留的指纹比
    (r) => (r.print ? r.print === subjectPrint(subject) : r.subject === subject) && (r.key !== legacy || new Date(r.receivedAt).getTime() === input.receivedAt.getTime()),
  );
}

export async function upsertSourceRecord(
  db: AppDb,
  input: {
    source: string;
    externalId: string;
    receivedAt: Date;
    subject: string;
    rawText: string;
    /** 发件人（亚马逊站点识别要用域名） */
    sender?: string;
    /** HTML 邮件里链接的域名 */
    linkHosts?: string;
    /** v3.4.0 邮件没有 Message-ID 时，v3.3.0 及更早存的 externalId（uid-N） */
    legacyId?: string;
    /** v3.15 哪一次拉的、哪个邮箱收的 */
    syncRunId?: string;
    mailboxId?: string;
  },
) {
  // v2.20.0: one mail with a NUL byte used to fail the whole pull.
  input = {
    ...input,
    externalId: stripNul(input.externalId),
    subject: stripNul(input.subject || ""),
    rawText: stripNul(input.rawText || ""),
  };
  const dedupeKey = buildDedupeKey(input.source, input.externalId);
  if (!dedupeKey) {
    return { inserted: false as const, reason: "bad_dedupe_key" as const };
  }

  const existing = await db
    .select({ id: sourceRecords.id })
    .from(sourceRecords)
    .where(eq(sourceRecords.dedupeKey, dedupeKey))
    .limit(1);
  if (existing[0] || (await sameMailElsewhere(db, input))) {
    return { inserted: false as const, reason: "duplicate" as const };
  }

  const classification = classifySourceMail({
    subject: input.subject,
    bodyText: input.rawText,
    sender: input.sender,
  });

  try {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: input.source,
        externalId: input.externalId,
        receivedAt: input.receivedAt,
        subject: input.subject || null,
        sender: stripNul(input.sender || "").trim().slice(-300) || null,
        linkHosts: stripNul(input.linkHosts || "") || null,
        // 和订单无关的邮件（验证码、广告……）不留正文。
        // 说过「以后这个发件人都有用」的照留，处理时要看。
        rawText: keepsMailBody(classification, input.subject, input.rawText) || (await ruleOf(db, input.sender)) === "useful" ? storedText(input.rawText) : null,
        storageUri: `${input.source === "manual" ? "manual" : "imap"}://${input.source}/${input.externalId}`,
        classification,
        processStatus: "pending",
        dedupeKey,
        syncRunId: input.syncRunId,
        mailboxId: input.mailboxId,
      })
      .returning();
    return { inserted: true as const, record: row! };
  } catch (err) {
    if (errorLooksUnique(err)) {
      return { inserted: false as const, reason: "duplicate" as const };
    }
    throw err;
  }
}

export async function listSourceRecords(
  db: AppDb,
  opts?: { limit?: number; status?: string },
) {
  const limit = Math.min(Math.max(opts?.limit || 50, 1), 200);
  const rows = opts?.status
    ? await db
        .select()
        .from(sourceRecords)
        .where(eq(sourceRecords.processStatus, opts.status))
        .orderBy(desc(sourceRecords.receivedAt))
        .limit(limit)
    : await db
        .select()
        .from(sourceRecords)
        .orderBy(desc(sourceRecords.receivedAt))
        .limit(limit);
  return rows.map((r) => (r.processStatus === "ignored" ? { ...r, rawText: null } : r));
}

/** `all`：连没归上的信（付款通知、没认出来的）存着的正文也给，只给管理员看。 */
export async function getSourceRecord(db: AppDb, id: string, opts?: { all?: boolean }) {
  const [row] = await db
    .select()
    .from(sourceRecords)
    .where(eq(sourceRecords.id, id));
  if (!row) return null;
  return row.processStatus === "ignored" && !opts?.all ? { ...row, rawText: null } : row;
}

/** Pending / stuck processing / failed sources eligible for crash recovery sweep. */
export async function listUnprocessedSourceIds(
  db: AppDb,
  limit = 50,
): Promise<string[]> {
  const rows = await db
    .select({ id: sourceRecords.id })
    .from(sourceRecords)
    .where(
      inArray(sourceRecords.processStatus, [
        "pending",
        "processing",
        "failed",
      ]),
    )
    .orderBy(asc(sourceRecords.receivedAt))
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((r) => r.id);
}

/**
 * Re-run unprocessed source records (T02 at scale). Safe to call after IMAP
 * sync so backlog is not limited to newly inserted ids.
 */
export async function sweepUnprocessedSources(
  db: AppDb,
  opts?: { limit?: number; actor?: string },
) {
  const ids = await listUnprocessedSourceIds(db, opts?.limit ?? 50);
  let processed = 0;
  let failed = 0;
  for (const id of ids) {
    const result = await processSourceRecord(db, id);
    if (result.ok) processed += 1;
    else failed += 1;
  }
  if (ids.length) {
    await db.insert(auditLogs).values({
      actor: opts?.actor || "mail_job",
      action: "mail.sweep_unprocessed",
      objectType: "source_record",
      summary: `来源积压清扫 scanned=${ids.length} processed=${processed} failed=${failed}`,
      diff: { scanned: ids.length, processed, failed },
    });
  }
  return {
    ok: failed === 0,
    scanned: ids.length,
    processed,
    failed,
  };
}

/**
 * v2.34.0 日历圆点: how many forwarder mails came in each Shanghai day between
 * fromDay and toDay ("YYYY-MM-DD", both included, at most ~3 months).
 * Mails that were filed as unrelated (ignored) and manual pastes do not count.
 */
export async function mailDayCounts(db: AppDb, fromDay: string, toDay: string): Promise<Record<string, number>> {
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  if (!DAY_RE.test(fromDay) || !DAY_RE.test(toDay) || fromDay > toDay) return {};
  const OFFSET = 8 * 3_600_000;
  const start = new Date(Date.parse(`${fromDay}T00:00:00Z`) - OFFSET);
  const end = new Date(Date.parse(`${toDay}T00:00:00Z`) - OFFSET + 86_400_000);
  if (end.getTime() - start.getTime() > 125 * 86_400_000) return {};
  const rows = await db
    .select({ receivedAt: sourceRecords.receivedAt })
    .from(sourceRecords)
    .where(
      and(
        gte(sourceRecords.receivedAt, start),
        lt(sourceRecords.receivedAt, end),
        notInArray(sourceRecords.source, ["manual", "paste", "api"]),
        ne(sourceRecords.processStatus, "ignored"),
      ),
    );
  const out: Record<string, number> = {};
  for (const r of rows) {
    const day = new Date(new Date(r.receivedAt).getTime() + OFFSET).toISOString().slice(0, 10);
    out[day] = (out[day] || 0) + 1;
  }
  return out;
}
