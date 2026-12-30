/**
 * B2: incremental IMAP sync by UID.
 *
 * Sequence numbers shift whenever mail is deleted or moved, and "the last N"
 * silently drops anything beyond N between two syncs. UIDs only grow within a
 * UIDVALIDITY epoch, so remembering the last ingested UID lets each run pick up
 * exactly where the previous one stopped.
 */
import { eq } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { mailCheckpoints } from "../db/schema.ts";

export type MailCheckpoint = { uidValidity: string; lastUid: number; /** 上次记的时间 */ at?: Date };

/** Largest batch one sync run ingests; the rest is picked up next run. */
export function incrementalBatchMax(): number {
  const n = Number(process.env.MAIL_SYNC_BATCH_MAX || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 500;
}

export function mailboxKey(host: string, user: string, folder = "INBOX") {
  return `${host.toLowerCase()}:${user.toLowerCase()}:${folder}`;
}

export type FetchPlan =
  | { mode: "initial"; reason: "no_checkpoint" | "uidvalidity_changed" }
  | { mode: "incremental"; uids: number[]; remaining: number };

/**
 * Decide what to fetch. `searchUids` are the UIDs the server returned for
 * `lastUid+1:*` (IMAP may echo the highest existing UID even when it is not
 * new, so anything ≤ lastUid is dropped here).
 */
export function planMailFetch(input: {
  checkpoint: MailCheckpoint | null;
  uidValidity: string;
  searchUids?: number[];
  batchMax?: number;
}): FetchPlan {
  const { checkpoint, uidValidity } = input;
  if (!checkpoint) return { mode: "initial", reason: "no_checkpoint" };
  if (checkpoint.uidValidity !== uidValidity) {
    return { mode: "initial", reason: "uidvalidity_changed" };
  }
  const batchMax = input.batchMax ?? incrementalBatchMax();
  const fresh = Array.from(
    new Set((input.searchUids || []).filter((u) => u > checkpoint.lastUid)),
  ).sort((a, b) => a - b);
  const uids = fresh.slice(0, batchMax);
  return { mode: "incremental", uids, remaining: fresh.length - uids.length };
}

export async function loadMailCheckpoint(
  db: AppDb,
  key: string,
): Promise<MailCheckpoint | null> {
  const [row] = await db
    .select()
    .from(mailCheckpoints)
    .where(eq(mailCheckpoints.mailboxKey, key));
  if (!row) return null;
  return { uidValidity: row.uidValidity, lastUid: Number(row.lastUid), at: row.updatedAt };
}

/** Never moves backwards within the same UIDVALIDITY. */
export async function saveMailCheckpoint(
  db: AppDb,
  key: string,
  next: MailCheckpoint,
): Promise<MailCheckpoint> {
  const current = await loadMailCheckpoint(db, key);
  const lastUid =
    current && current.uidValidity === next.uidValidity
      ? Math.max(current.lastUid, next.lastUid)
      : next.lastUid;
  await db
    .insert(mailCheckpoints)
    .values({
      mailboxKey: key,
      uidValidity: next.uidValidity,
      lastUid,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: mailCheckpoints.mailboxKey,
      set: { uidValidity: next.uidValidity, lastUid, updatedAt: new Date() },
    });
  return { uidValidity: next.uidValidity, lastUid };
}
