/** mailIngest · imapSync (split from server/services/mailIngest.ts). */
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";
import dnsPromises from "node:dns/promises";
import { isIP } from "node:net";
import { isBlockedAddress } from "../remoteImage.ts";
import { incrementalBatchMax, loadMailCheckpoint, mailboxKey, planMailFetch, saveMailCheckpoint } from "../mailCheckpoint.ts";
import { deriveRunStatus, finishSyncRun, startSyncRun, withSyncLock } from "../syncRuns.ts";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { effectiveMailConfig } from "../appSettings.ts";
import { mailPublicStatus } from "./config.ts";
import { processSourceRecord } from "./process.ts";
import { checkWindow, imapBounds, type MailWindow } from "../../../src/domain/mailWindow.ts";
import { sweepUnprocessedSources, upsertSourceRecord } from "./sourceStore.ts";
import {
  MAIL_STOPPED_MESSAGE,
  beginMailLive,
  endMailLive,
  mailAuthPause,
  mailErrorKind,
  mailStopRequested,
  setMailAuthPause,
  setMailLiveTotal,
  tickMailLive,
} from "./liveState.ts";
import { linkHostsOf } from "./linkHosts.ts";

export type MailPullRange = "since_last" | "7d" | "30d" | "window";

export const MAIL_PULL_RANGES: MailPullRange[] = ["since_last", "7d", "30d", "window"];

/** One IMAP FETCH asks for this many mails; progress and 「停止拉取」 move per batch. */
const FETCH_CHUNK = 10;
const MAX_MAIL_BYTES = 10 * 1024 * 1024;
const MAIL_HOST_BLOCKED_MSG =
  "不允许连接本机或内网邮件服务器（内网自建邮箱请在 .env 设置 MAIL_ALLOW_PRIVATE_HOST=1）";

export async function checkMailHostAllowed(host: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (process.env.MAIL_ALLOW_PRIVATE_HOST === "1") return { ok: true };
  const bare = host.trim().replace(/^\[|\]$/g, "");
  if (!bare) return { ok: false, message: MAIL_HOST_BLOCKED_MSG };
  if (isIP(bare)) {
    return isBlockedAddress(bare) ? { ok: false, message: MAIL_HOST_BLOCKED_MSG } : { ok: true };
  }
  try {
    const addrs = await dnsPromises.lookup(bare, { all: true, verbatim: true });
    // 代理软件（fake-ip 模式）把所有域名解析到 198.18.0.0/15，再转发到真实服务器：不能当内网拦。
    if (addrs.some((a) => isBlockedAddress(a.address) && !/^198\.1[89]\./.test(a.address))) {
      return { ok: false, message: MAIL_HOST_BLOCKED_MSG };
    }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

type ProcessTally = { recognized: number; review: number; ignored: number };

export async function syncMailInbox(
  db: AppDb,
  opts?: {
    limit?: number;
    process?: boolean;
    mode?: string;
    /** v2.20.0 拉取范围: since the last pull (default), or the last 7 / 30 days. */
    range?: MailPullRange;
    /** v2.20.0 仅未读邮件. */
    unreadOnly?: boolean;
    /** v2.34.0 range "window": Shanghai wall-clock from / to, at most 90 days. */
    window?: MailWindow;
  },
) {
  const mode = opts?.mode || "manual";
  const range: MailPullRange = MAIL_PULL_RANGES.includes(opts?.range as MailPullRange)
    ? (opts!.range as MailPullRange)
    : "since_last";
  const unreadOnly = Boolean(opts?.unreadOnly);
  const win = range === "window" ? checkWindow(opts?.window, Date.now()) : null;
  if (win && !win.ok) {
    return { ok: false as const, runStatus: "skipped" as const, message: win.message };
  }
  const pause = mailAuthPause();
  if (pause && mode !== "manual") {
    // Scheduled pulls wait until a manual pull works or the board restarts.
    return {
      ok: false as const,
      paused: true as const,
      runStatus: "skipped" as const,
      message: "邮箱登录失败后自动拉取已暂停：改好 .env 的授权码并重启，或在「录入与运维」手动重试",
    };
  }
  return withSyncLock("mail_sync", async () => {
    const run = await startSyncRun(db, { kind: "mail_sync", mode });
    const status = mailPublicStatus();
    if (!status.configured) {
      await finishSyncRun(db, run.id, {
        status: "failed",
        error: "还没设置邮箱：到「设置 → 邮件接入」填邮箱和授权码（或在 .env 填 MAIL_PROVIDER / MAIL_USER / MAIL_AUTH_CODE）",
      });
      return {
        ok: false as const,
        runId: run.id,
        runStatus: "failed" as const,
        message: "还没设置邮箱：到「设置 → 邮件接入」填邮箱和授权码（或在 .env 填 MAIL_PROVIDER / MAIL_USER / MAIL_AUTH_CODE）",
      };
    }

    const cfg = effectiveMailConfig();
    const user = cfg.user!;
    const pass = cfg.authCode!;
    const host = cfg.host!;
    const port = cfg.port;
    const limit = Math.min(
      Math.max(opts?.limit || status.syncLimit, 1),
      100,
    );
    const source =
      status.provider === "qq" ? "qq_mail" : status.provider || "mail";

    const hostCheck = await checkMailHostAllowed(host);
    if (!hostCheck.ok) {
      await finishSyncRun(db, run.id, {
        status: "failed",
        error: hostCheck.message,
      });
      return {
        ok: false as const,
        runId: run.id,
        runStatus: "failed" as const,
        fetched: 0,
        inserted: 0,
        duplicates: 0,
        processed: 0,
        source,
        message: hostCheck.message,
      };
    }

    const client = new ImapFlow({
      host,
      port,
      secure: true,
      auth: { user, pass },
      logger: false,
      connectionTimeout: 30_000,
      greetingTimeout: 30_000,
    });
    // Without a listener an async socket error would crash the process.
    client.on("error", () => {});

    let fetched = 0;
    let inserted = 0;
    let duplicates = 0;
    let processed = 0;
    const insertedIds: string[] = [];
    let fetchMode: "initial" | "incremental" | "range" = "initial";
    let backlog = 0;
    let stopped = false;
    let outside = 0;
    const tally: ProcessTally = { recognized: 0, review: 0, ignored: 0 };
    beginMailLive(run.id);
    let connected = false;

    try {
      await client.connect();
      connected = true;
      try {
        const lock = await client.getMailboxLock("INBOX");
        try {
          const mailbox = client.mailbox || null;
          const total = mailbox ? mailbox.exists || 0 : 0;
          const uidValidity = String(mailbox ? mailbox.uidValidity ?? "" : "");
          const key = mailboxKey(host, user, "INBOX");
          const checkpoint = await loadMailCheckpoint(db, key);
          let maxUidSeen = checkpoint?.lastUid ?? 0;

          const ingest = async (msg: {
            uid: number;
            size?: number;
            source?: Buffer;
            envelope?: { messageId?: string; subject?: string };
            internalDate?: Date | string;
          }) => {
            tickMailLive();
            if (!win && msg.uid > maxUidSeen) maxUidSeen = msg.uid;
            if (
              (typeof msg.size === "number" && msg.size > MAX_MAIL_BYTES) ||
              (msg.source && msg.source.length > MAX_MAIL_BYTES)
            ) {
              return;
            }
            const parsed = await simpleParser(msg.source || Buffer.alloc(0));
            const messageId =
              (parsed.messageId || msg.envelope?.messageId || `uid-${msg.uid}`)
                .toString()
                .replace(/[<>\s]/g, "")
                .slice(0, 256);
            const subject = String(
              parsed.subject || msg.envelope?.subject || "",
            );
            const text = String(
              parsed.text ||
                (typeof parsed.html === "string"
                  ? parsed.html.replace(/<[^>]+>/g, " ")
                  : "") ||
                "",
            );
            const receivedAt =
              parsed.date ||
              (msg.internalDate ? new Date(msg.internalDate) : new Date());
            // A chosen window leaves 「自上次拉取以来」 where it was: mails between
            // the last pull and this window must still come next time.
            if (win?.ok) {
              // IMAP searches by whole days; cut to the minute here.
              const t = receivedAt.getTime();
              if (t < win.fromMs || t > win.toMs) {
                outside += 1;
                return;
              }
            }
            fetched += 1;

            const write = await upsertSourceRecord(db, {
              source,
              externalId: messageId || `uid-${msg.uid}`,
              receivedAt,
              subject,
              rawText: text,
              sender: parsed.from?.text,
              linkHosts: linkHostsOf(parsed.html),
            });
            if (write.inserted) {
              inserted += 1;
              insertedIds.push(write.record.id);
            } else if (write.reason === "duplicate") {
              duplicates += 1;
            }
          };

          const query = {
            uid: true,
            size: true,
            envelope: true,
            source: true,
            internalDate: true,
          } as const;
          const unread = unreadOnly ? { seen: false } : {};
          const searchUids = async (q: Record<string, unknown>) =>
            ((await client.search({ ...q, ...unread }, { uid: true })) || []) as number[];

          /** Fetch by UID in small batches; stop between batches when asked. */
          const fetchUids = async (uids: number[]) => {
            setMailLiveTotal(uids.length);
            for (let i = 0; i < uids.length; i += FETCH_CHUNK) {
              if (mailStopRequested()) {
                stopped = true;
                break;
              }
              let chunk = uids.slice(i, i + FETCH_CHUNK);
              const fetchAll = (
                client as unknown as {
                  fetchAll?: (
                    range: number[],
                    q: { uid: true; size: true },
                    opts: { uid: true },
                  ) => Promise<{ uid: number; size?: number }[]>;
                }
              ).fetchAll;
              if (typeof fetchAll === "function") {
                const metas = await fetchAll.call(client, chunk, { uid: true, size: true }, { uid: true });
                const oversized = new Set<number>();
                for (const m of metas) {
                  if (typeof m.size === "number" && m.size > MAX_MAIL_BYTES) {
                    oversized.add(m.uid);
                    if (!win && m.uid > maxUidSeen) maxUidSeen = m.uid;
                  }
                }
                if (oversized.size) chunk = chunk.filter((u) => !oversized.has(u));
                if (!chunk.length) continue;
              }
              for await (const msg of client.fetch(chunk, query, { uid: true })) {
                await ingest(msg as Parameters<typeof ingest>[0]);
              }
            }
          };

          if (win?.ok) {
            // v2.34.0 日历选择: one window of at most 90 days.
            fetchMode = "range";
            const uids = total ? (await searchUids(imapBounds(win.fromMs, win.toMs))).sort((a, b) => a - b) : [];
            const cap = incrementalBatchMax();
            backlog = Math.max(0, uids.length - cap);
            await fetchUids(uids.slice(-cap));
          } else if (range !== "since_last") {
            // 最近 7 / 30 天: re-reads that window; mails already in are duplicates.
            fetchMode = "range";
            const days = range === "7d" ? 7 : 30;
            const since = new Date(Date.now() - days * 86_400_000);
            const uids = total ? (await searchUids({ since })).sort((a, b) => a - b) : [];
            const cap = incrementalBatchMax();
            backlog = Math.max(0, uids.length - cap);
            await fetchUids(uids.slice(-cap));
          } else {
            const plan = planMailFetch({
              checkpoint,
              uidValidity,
              searchUids:
                checkpoint && checkpoint.uidValidity === uidValidity && total
                  ? await searchUids({ uid: `${checkpoint.lastUid + 1}:*` })
                  : [],
            });
            fetchMode = plan.mode;
            if (plan.mode === "incremental") {
              backlog = plan.remaining;
              await fetchUids(plan.uids);
            } else if (total) {
              // First run (or mailbox recreated): backfill the newest `limit`.
              const uids = (await searchUids({ all: true })).sort((a, b) => a - b);
              await fetchUids(uids.slice(-limit));
            } else {
              setMailLiveTotal(0);
            }
          }

          if (!win && uidValidity && (maxUidSeen > 0 || !checkpoint)) {
            await saveMailCheckpoint(db, key, {
              uidValidity,
              lastUid:
                maxUidSeen ||
                // Nothing taken: start from just below the next UID.
                Math.max(0, Number(mailbox?.uidNext ?? 1) - 1),
            });
          }

          if (!total) {
            await finishSyncRun(db, run.id, {
              status: "ok",
              total: 0,
              synced: 0,
              skipped: 0,
            });
            setMailAuthPause(null);
            return {
              ok: true as const,
              runId: run.id,
              runStatus: "ok" as const,
              fetched: 0,
              inserted: 0,
              duplicates: 0,
              processed: 0,
              recognized: 0,
              review: 0,
              fetchMode,
              message: "收件箱为空",
            };
          }
        } finally {
          lock.release();
        }
      } finally {
        try {
          await client.logout();
        } catch {
          /* ignore */
        }
      }

      let swept = 0;
      if (opts?.process !== false) {
        for (const id of insertedIds) {
          const result = await processSourceRecord(db, id);
          if (!result.ok) continue;
          processed += 1;
          const action = "action" in result ? result.action : null;
          if (action === "order_created" || action === "order_updated") tally.recognized += 1;
          else if (action === "review_enqueued") tally.review += 1;
          else if (action === "ignored") tally.ignored += 1;
        }
        // G4: also drain backlog left pending/processing/failed from prior crashes.
        const sweep = await sweepUnprocessedSources(db, {
          limit: Math.max(limit, 20),
          actor: "mail_job",
        });
        swept = sweep.processed;
      }

      await db.insert(auditLogs).values({
        actor: "mail_job",
        action: "mail.sync",
        objectType: "sync_run",
        objectId: run.id,
        summary: `同步 ${source} fetched=${fetched} inserted=${inserted} dup=${duplicates} processed=${processed} swept=${swept}`,
        diff: {
          host,
          user: status.userMasked,
          fetched,
          inserted,
          duplicates,
          processed,
          recognized: tally.recognized,
          review: tally.review,
          ignored: tally.ignored,
          swept,
          mode,
          fetchMode,
          range,
          window: win?.ok ? opts?.window : undefined,
          unreadOnly,
          stopped,
          backlog,
          outside,
        },
      });

      const runStatus = stopped
        ? ("partial" as const)
        : deriveRunStatus({
            synced: inserted,
            failed: 0,
            skipped: duplicates,
          });
      await finishSyncRun(db, run.id, {
        status: runStatus,
        total: fetched,
        synced: inserted,
        failed: 0,
        skipped: duplicates,
        error: stopped ? MAIL_STOPPED_MESSAGE : undefined,
      });
      setMailAuthPause(null);

      return {
        ok: true as const,
        runId: run.id,
        runStatus,
        fetched,
        inserted,
        duplicates,
        processed,
        recognized: tally.recognized,
        review: tally.review,
        swept,
        source,
        fetchMode,
        backlog,
        stopped,
        outside,
      };
    } catch (err) {
      // Never store or return the authorization code, even inside a server message.
      let message = explainMailError(err, pass, user);
      if (connected && mailErrorKind(message) === "other") {
        // Logged in fine; something broke while reading or saving mail.
        message = `拉取失败：${message.replace(/^连接失败：/, "")}`;
      }
      if (mailErrorKind(message) === "auth") setMailAuthPause(message);
      await finishSyncRun(db, run.id, {
        status: "failed",
        total: fetched,
        synced: inserted,
        failed: 1,
        skipped: duplicates,
        error: message,
      });
      return {
        ok: false as const,
        runId: run.id,
        runStatus: "failed" as const,
        fetched,
        inserted,
        duplicates,
        processed,
        source,
        message,
      };
    } finally {
      endMailLive();
    }
  });
}

/**
 * 「测试连接」for the mail settings: log in and open INBOX, nothing else.
 * Values typed but not saved yet win over saved ones. Never throws; the
 * message is shown on the page and never contains the authorization code.
 */
export async function testMailLogin(input: {
  user: string;
  authCode: string;
  host: string;
  port: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; message: string; total?: number; ms: number }> {
  const hostCheck = await checkMailHostAllowed(input.host);
  if (!hostCheck.ok) return { ok: false, message: hostCheck.message, ms: 0 };
  const started = Date.now();
  const client = new ImapFlow({
    host: input.host,
    port: input.port,
    secure: true,
    auth: { user: input.user, pass: input.authCode },
    logger: false,
    connectionTimeout: input.timeoutMs ?? 15_000,
    greetingTimeout: input.timeoutMs ?? 15_000,
  });
  // Without a listener an async socket error would crash the process.
  client.on("error", () => {});
  try {
    await client.connect();
    const box = await client.mailboxOpen("INBOX", { readOnly: true });
    const total = box?.exists ?? 0;
    await client.logout().catch(() => {});
    return { ok: true, message: `登录成功，收件箱有 ${total} 封邮件。`, total, ms: Date.now() - started };
  } catch (err) {
    try {
      client.close();
    } catch {
      /* already closed */
    }
    return { ok: false, message: explainMailError(err, input.authCode, input.user), ms: Date.now() - started };
  }
}

const countCache = new Map<string, { at: number; count: number }>();
const COUNT_TTL_MS = 60_000;

/**
 * v2.34.0 「预计拉取约 N 封」: log in, search the window's days, count.
 * IMAP searches whole days, so the number is approximate. Cached a minute
 * per window so moving around the calendar does not keep logging in.
 */
export async function countMailWindow(input: {
  window: MailWindow;
  unreadOnly?: boolean;
  nowMs?: number;
}): Promise<{ ok: true; count: number; cached: boolean } | { ok: false; message: string }> {
  const win = checkWindow(input.window, input.nowMs ?? Date.now());
  if (!win.ok) return { ok: false, message: win.message };
  const status = mailPublicStatus();
  if (!status.configured) return { ok: false, message: "还没设置邮箱" };
  const cfg = effectiveMailConfig();
  const hostCheck = await checkMailHostAllowed(cfg.host!);
  if (!hostCheck.ok) return { ok: false, message: hostCheck.message };
  const key = `${cfg.host}|${cfg.user}|${input.window.from}|${input.window.to}|${input.unreadOnly ? 1 : 0}`;
  const hit = countCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < COUNT_TTL_MS) return { ok: true, count: hit.count, cached: true };
  const client = new ImapFlow({
    host: cfg.host!,
    port: cfg.port,
    secure: true,
    auth: { user: cfg.user!, pass: cfg.authCode! },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    let count = 0;
    try {
      const { since, before } = imapBounds(win.fromMs, win.toMs);
      // Without the widening: the days the window names.
      const q: Record<string, unknown> = {
        since: new Date(since.getTime() + 86_400_000),
        before: new Date(before.getTime() - 86_400_000),
      };
      if (input.unreadOnly) q.seen = false;
      const uids = ((await client.search(q, { uid: true })) || []) as number[];
      count = uids.length;
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
    if (countCache.size > 50) countCache.clear();
    countCache.set(key, { at: now, count });
    return { ok: true, count, cached: false };
  } catch (err) {
    try {
      client.close();
    } catch {
      /* already closed */
    }
    return { ok: false, message: explainMailError(err, cfg.authCode ?? undefined, cfg.user ?? undefined) };
  }
}

export function resetMailCountCache() {
  countCache.clear();
}

function redactToken(text: string, value: string): string {
  if (!value || value.length < 4) return text;
  return text.split(value).join("***");
}

/** Turn an IMAP / network error into a hint the user can act on. */
export function explainMailError(err: unknown, secret?: string, user?: string) {
  const e = err as { message?: string; code?: string; authenticationFailed?: boolean; responseText?: string };
  let raw = String(e?.responseText || e?.message || err || "");
  if (secret) {
    raw = raw.split(secret).join("***");
    const forms = [
      Buffer.from(secret, "utf8").toString("base64"),
      ...(user
        ? [
            Buffer.from(`\0${user}\0${secret}`, "utf8").toString("base64"),
            Buffer.from(`${user}\0${user}\0${secret}`, "utf8").toString("base64"),
          ]
        : []),
    ];
    for (const f of forms) {
      raw = redactToken(raw, f);
      raw = redactToken(raw, f.replace(/=+$/, ""));
    }
  }
  raw = raw.slice(0, 200);
  if (e?.authenticationFailed || /auth|login|password|LOGIN|invalid credentials/i.test(raw)) {
    return `登录失败：邮箱或授权码不对（注意要填授权码，不是邮箱登录密码），并确认邮箱已开启 IMAP。${raw ? `（${raw}）` : ""}`;
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(String(e?.code) + raw)) {
    return `找不到邮件服务器，请检查服务器地址或网络。（${raw}）`;
  }
  if (/ETIMEDOUT|timeout|ECONNREFUSED|ECONNRESET/i.test(String(e?.code) + raw)) {
    return `连不上邮件服务器（超时或被拒绝），请检查网络、服务器地址和端口。（${raw}）`;
  }
  return `连接失败：${raw || "未知原因"}`;
}
