/**
 * v3.15 跟买货无关的信只留 90 天：到期清掉标题、发件人，以前的版本存过正文的一起清。
 * 做过标记、写过备注的不清；写着亚马逊订单号的可能是漏认的，也不清。
 * 这一行还留着（编号和标题的指纹），再拉到同一天时认得出是读过的，不会又拉进来。
 */
import { sql } from "drizzle-orm";
import { KEEP_TITLE_DAYS } from "../../../shared/domain/mailInbox.ts";
import { MAIL_SOURCES } from "../../../shared/domain/mailSources.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";
import { rowsOf } from "../mailInbox/list.ts";
import { SENDER_USELESS } from "./senderRules.ts";

export async function clearOldTitles(db: AppDb, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - KEEP_TITLE_DAYS * 86_400_000).toISOString();
  const sources = sql.join(MAIL_SOURCES.map((s) => sql`${s}`), sql`, `);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const rows = await rowsOf<{ id: string }>(tx, sql`
      UPDATE source_records SET subject = NULL, sender = NULL, link_hosts = NULL, raw_text = NULL,
        process_result = coalesce(process_result, '{}'::jsonb) || jsonb_build_object('clearedAt', ${now.toISOString()}::text, 'subjectPrint', left(encode(sha256(convert_to(coalesce(subject, ''), 'UTF8')), 'hex'), 16))
      WHERE process_status = 'ignored' AND process_result->>'reason' IN ('non_actionable_classification', ${SENDER_USELESS})
        AND received_at < ${before}::timestamptz AND process_result->>'clearedAt' IS NULL AND source IN (${sources})
        AND coalesce(subject, '') || ' ' || coalesce(raw_text, '') !~ '(^|[^0-9-])[0-9]{3}-[0-9]{7}-[0-9]{7}([^0-9-]|$)'
        AND NOT EXISTS (SELECT 1 FROM mail_marks m WHERE m.source_record_id = source_records.id AND (m.mark IS NOT NULL OR m.note <> ''))
        AND NOT EXISTS (SELECT 1 FROM sync_runs y WHERE y.id = source_records.sync_run_id AND y.started_at >= ${before}::timestamptz)
      RETURNING id`);
    if (rows.length) await tx.insert(auditLogs).values({ actor: "mail_job", action: "mail.clear_titles", objectType: "source_record", summary: `跟买货无关的信满 ${KEEP_TITLE_DAYS} 天，清掉 ${rows.length} 封的标题和发件人`, diff: { cleared: rows.length } });
    return rows.length;
  });
}
