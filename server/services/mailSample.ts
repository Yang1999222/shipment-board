/** v3 复制脱敏样本（R1.2）：列邮件、把一封换成可以发给别人的样本。只读，不写库、不外发。 */
import { desc, eq, ilike, or } from "drizzle-orm";
import { mailBody } from "../../shared/domain/mailBody.ts";
import { buildMailSample, type MailSample } from "../../shared/domain/mailSample.ts";
import type { AppDb } from "../db/client.ts";
import { boardMembers, forwardingWarehouses, sourceRecords } from "../db/schema.ts";
import { mailAccounts } from "./appSettings.ts";

const LIST_MAX = 50;
const TEXT_MAX = 20_000;
const EXTRA_MAX = 30;

/** 最近的邮件；q 按标题和发件人找。不带正文。 */
export async function listMailForSample(db: AppDb, q: string) {
  const like = `%${q.trim().slice(0, 80).replace(/[\\%_]/g, "\\$&")}%`;
  return db
    .select({
      id: sourceRecords.id,
      subject: sourceRecords.subject,
      sender: sourceRecords.sender,
      receivedAt: sourceRecords.receivedAt,
      status: sourceRecords.processStatus,
    })
    .from(sourceRecords)
    .where(q.trim() ? or(ilike(sourceRecords.subject, like), ilike(sourceRecords.sender, like)) : undefined)
    .orderBy(desc(sourceRecords.receivedAt), sourceRecords.id)
    .limit(LIST_MAX);
}

export async function mailSample(db: AppDb, id: string, extra: string[]): Promise<(MailSample & { cut: boolean }) | null> {
  const [row] = await db.select().from(sourceRecords).where(eq(sourceRecords.id, id)).limit(1);
  if (!row) return null;
  const [warehouses, members] = await Promise.all([
    db
      .select({ recipient: forwardingWarehouses.recipient, phone: forwardingWarehouses.phone, address: forwardingWarehouses.address })
      .from(forwardingWarehouses),
    db.select({ name: boardMembers.name }).from(boardMembers),
  ]);
  // 停用的邮箱也算：邮件可能是停用之前读进来的
  const users = mailAccounts().map((a) => a.user?.trim() || "");
  const text = mailBody(row.rawText);
  const sample = buildMailSample(
    { subject: row.subject, sender: row.sender, linkHosts: row.linkHosts, text: text.slice(0, TEXT_MAX) },
    {
      names: [...warehouses.map((w) => w.recipient), ...members.map((m) => m.name)],
      phones: warehouses.map((w) => w.phone),
      addresses: warehouses.map((w) => w.address),
      extra: [
        ...extra.slice(0, EXTRA_MAX).map((x) => x.slice(0, 100)),
        // 自己的邮箱和 @ 前面那段（太短的会误伤普通词）
        ...users.flatMap((u) => [u, u.split("@")[0] || ""]).filter((x) => x.length >= 5),
      ],
    },
  );
  return { ...sample, cut: text.length > TEXT_MAX };
}
