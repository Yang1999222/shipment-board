/** mailIngest · imapSync (split from server/services/mailIngest.ts). */
import type { AppDb } from "../../db/client.ts";
import { auditLogs } from "../../db/schema.ts";
import { createHash } from "node:crypto";
import dnsPromises from "node:dns/promises";
import { isIP } from "node:net";
import { isBlockedAddress } from "../remoteImage.ts";
import { incrementalBatchMax, loadMailCheckpoint, mailboxKey, planMailFetch, saveMailCheckpoint } from "../mailCheckpoint.ts";
import { finishSyncRun, startSyncRun, withSyncLock } from "../syncRuns.ts";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { isReadyMailAccount, mailAccounts, type ReadyMailAccount } from "../appSettings.ts";
import { mailSourceOf, providerForHost, takesPassword } from "../../../shared/domain/mailSources.ts";
import { mailAccountLabels, mailBoxId, mailPublicStatus, maskMailUser } from "./config.ts";
import { processSourceRecord } from "./process.ts";
import { checkWindow, imapBounds, type MailWindow } from "../../../src/domain/mailWindow.ts";
import { settleReviews } from "./reviewSweep.ts";
import { sweepUnprocessedSources, upsertSourceRecord } from "./sourceStore.ts";
import {
  MAIL_STOPPED_MESSAGE,
  beginMailLive,
  endMailLive,
  mailAuthPause,
  mailErrorKind,
  mailStopRequested,
  setMailAuthPause,
  setMailLiveMailbox,
  setMailLiveTotal,
  tickMailLive,
  type MailErrorKind,
} from "./liveState.ts";
import { countsOfRun } from "../mailInbox/list.ts";
import { noteCoverage } from "./coverage.ts";
import { linkHostsOf } from "./linkHosts.ts";
import { stripTags } from "../../../shared/domain/stripTags.ts";

export type MailPullRange = "since_last" | "7d" | "30d" | "window";

export const MAIL_PULL_RANGES: MailPullRange[] = ["since_last", "7d", "30d", "window"];

/** One IMAP FETCH asks for this many mails; progress and 「停止拉取」 move per batch. */
const FETCH_CHUNK = 10;
export const MAX_MAIL_BYTES = 10 * 1024 * 1024;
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

/** v3.4.0 一次拉取里，某一个邮箱读得怎么样。 */
export type MailboxOutcome = {
  id: string;
  /** 打码后的地址 */
  label: string;
  ok: boolean;
  /** 登录失败后暂停中，这次没去读 */
  paused?: boolean;
  /** 点了停止，还没轮到它 */
  skipped?: boolean;
  fetched: number;
  inserted: number;
  duplicates: number;
  message?: string;
  errorKind?: MailErrorKind | null;
};

const NO_MAILBOX_MSG =
  "还没设置邮箱：到「设置 → 邮件接入」填邮箱和授权码（或在 .env 填 MAIL_PROVIDER / MAIL_USER / MAIL_AUTH_CODE）";
const PAUSED_MSG = "登录失败后自动拉取已暂停：到「设置 → 数据接入」更换授权码，或在「录入与运维」手动重试";

type PullOptions = {
  limit: number;
  range: MailPullRange;
  unreadOnly: boolean;
  win: Extract<ReturnType<typeof checkWindow>, { ok: true }> | null;
  /** 哪一次拉的，记在每封信上 */
  runId: string;
};

type PullResult = {
  ok: boolean;
  message?: string;
  fetched: number;
  inserted: number;
  duplicates: number;
  outside: number;
  backlog: number;
  stopped: boolean;
  empty: boolean;
  fetchMode: "initial" | "incremental" | "range";
  insertedIds: string[];
};

/**
 * 没有 Message-ID 的信拿什么当编号。早先用 uid-N，两个同一家的邮箱会撞号、丢掉一封，
 * 所以改用内容算：同一封信不管从哪个邮箱进来都一样。
 */
function contentId(parts: (string | undefined)[]): string {
  return `nomid-${createHash("sha256").update(parts.map((p) => p ?? "").join("\u0000")).digest("hex").slice(0, 40)}`;
}

export type ReadMail = { externalId: string; /** 信里有自己的编号 */ hasId: boolean; subject: string; text: string; sender: string | undefined; sentAt: Date | null; linkHosts: string };

/** 把读到的一封拆成标题、正文、发件人；没有 Message-ID 的按内容编一个号。 */
export async function readMail(msg: { source?: Buffer; envelope?: { messageId?: string; subject?: string }; internalDate?: Date | string }): Promise<ReadMail> {
  const parsed = await simpleParser(msg.source || Buffer.alloc(0));
  const messageId = String(parsed.messageId || msg.envelope?.messageId || "").replace(/[<>\s]/g, "").slice(0, 256);
  const subject = String(parsed.subject || msg.envelope?.subject || "");
  const text = String(parsed.text || (typeof parsed.html === "string" ? stripTags(parsed.html) : "") || "");
  const sentAt = parsed.date || (msg.internalDate ? new Date(msg.internalDate) : null);
  return { externalId: messageId || contentId([sentAt?.toISOString(), parsed.from?.text, subject, text]), hasId: Boolean(messageId), subject, text, sender: parsed.from?.text, sentAt, linkHosts: linkHostsOf(parsed.html) };
}

const ICLOUD_HOST = "imap.mail.me.com";

const isAuthError = (err: unknown) => {
  const e = err as { authenticationFailed?: boolean; responseText?: string; message?: string };
  return Boolean(e?.authenticationFailed) || /auth|login|password|invalid credentials/i.test(String(e?.responseText || e?.message || ""));
};

/**
 * 登录，返回连好的连接；登不上就抛错。
 * iCloud：Apple 说用户名一般只填 @ 前面的部分，所以完整地址被拒时再用前半段试一次。
 * 只在账号密码不对时试，连不上、超时不试；别的服务商都不试，免得被锁。
 */
export async function connectMail(o: { host: string; port: number; user: string; pass: string; timeoutMs: number }): Promise<ImapFlow> {
  const once = async (user: string) => {
    const client = new ImapFlow({
      host: o.host,
      port: o.port,
      secure: true,
      auth: { user, pass: o.pass },
      logger: false,
      connectionTimeout: o.timeoutMs,
      greetingTimeout: o.timeoutMs,
    });
    // Without a listener an async socket error would crash the process.
    client.on("error", () => {});
    try {
      await client.connect();
      return client;
    } catch (err) {
      try {
        client.close();
      } catch {
        /* already closed */
      }
      throw err;
    }
  };
  try {
    return await once(o.user);
  } catch (err) {
    const local = o.user.split("@")[0]!;
    if (o.host.toLowerCase() !== ICLOUD_HOST || !local || local === o.user || !isAuthError(err)) throw err;
    return await once(local);
  }
}

/** 登录一个邮箱，把信存成来源记录。只读信，不处理；不抛错。 */
async function pullMailbox(db: AppDb, account: ReadyMailAccount, opts: PullOptions): Promise<PullResult> {
  const { user, authCode: pass, host, port } = account;
  const { limit, range, unreadOnly, win } = opts;
  const source = mailSourceOf(account.provider);
  const out: PullResult = {
    ok: false,
    fetched: 0,
    inserted: 0,
    duplicates: 0,
    outside: 0,
    backlog: 0,
    stopped: false,
    empty: false,
    fetchMode: "initial",
    insertedIds: [],
  };

  const hostCheck = await checkMailHostAllowed(host);
  if (!hostCheck.ok) return { ...out, message: hostCheck.message };

  let connected = false;

  try {
    const client = await connectMail({ host, port, user, pass, timeoutMs: 30_000 });
    connected = true;
    try {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const mailbox = client.mailbox || null;
        const total = mailbox ? mailbox.exists || 0 : 0;
        const uidValidity = String(mailbox ? mailbox.uidValidity ?? "" : "");
        const key = mailboxKey(host, user, "INBOX");
        const checkpoint = await loadMailCheckpoint(db, key);
        // 邮箱重建过（UIDVALIDITY 变了）编号从头来，旧的大编号不能沿用
        let maxUidSeen = checkpoint && checkpoint.uidValidity === uidValidity ? checkpoint.lastUid : 0;
        // 按日期、按天数拉只是补读一段：不动「读到哪」，不然更早没读的信就被跳过了
        const moves = !win && (range === "since_last" || !checkpoint);
        const began = new Date();
        /** 这次把哪一段读全了；没读全的是 null */
        let whole: { from: Date; to: Date; kind: "window" | "chain"; restart?: boolean } | null = null;

        const ingest = async (msg: {
          uid: number;
          size?: number;
          source?: Buffer;
          envelope?: { messageId?: string; subject?: string };
          internalDate?: Date | string;
        }) => {
          tickMailLive();
          if (moves && msg.uid > maxUidSeen) maxUidSeen = msg.uid;
          if (
            (typeof msg.size === "number" && msg.size > MAX_MAIL_BYTES) ||
            (msg.source && msg.source.length > MAX_MAIL_BYTES)
          ) {
            return;
          }
          const mail = await readMail(msg);
          const receivedAt = mail.sentAt ?? new Date();
          // A chosen window leaves 「自上次拉取以来」 where it was: mails between
          // the last pull and this window must still come next time.
          if (win) {
            // IMAP searches by whole days; cut to the minute here.
            const t = receivedAt.getTime();
            if (t < win.fromMs || t > win.toMs) {
              out.outside += 1;
              return;
            }
          }
          out.fetched += 1;

          const write = await upsertSourceRecord(db, {
            source,
            externalId: mail.externalId,
            legacyId: mail.hasId ? undefined : `uid-${msg.uid}`,
            receivedAt,
            subject: mail.subject,
            rawText: mail.text,
            sender: mail.sender,
            linkHosts: mail.linkHosts,
            syncRunId: opts.runId,
            mailboxId: mailBoxId(account),
          });
          if (write.inserted) {
            out.inserted += 1;
            out.insertedIds.push(write.record.id);
          } else if (write.reason === "duplicate") {
            out.duplicates += 1;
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

        let gone = false;
        /** Fetch by UID in small batches; stop between batches when asked. */
        const fetchUids = async (uids: number[]) => {
          setMailLiveTotal(uids.length);
          for (let i = 0; i < uids.length; i += FETCH_CHUNK) {
            if (mailStopRequested()) {
              out.stopped = true;
              break;
            }
            // 读的时候被停用、删掉、清掉授权码或换了地址：后面的不读了
            if (!mailAccounts().some((a) => a.id === account.id && isReadyMailAccount(a) && a.user === user && a.host === host)) {
              gone = true;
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
                  if (moves && m.uid > maxUidSeen) maxUidSeen = m.uid;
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

        if (win || range !== "since_last") {
          // v2.34.0 日历选择: one window of at most 90 days. 最近 7 / 30 天:
          // re-reads that window; mails already in are duplicates.
          out.fetchMode = "range";
          const bounds = win
            ? imapBounds(win.fromMs, win.toMs)
            : { since: new Date(Date.now() - (range === "7d" ? 7 : 30) * 86_400_000) };
          whole = win ? { kind: "window", from: new Date(win.fromMs), to: new Date(Math.min(win.toMs, began.getTime())) } : { kind: "window", from: bounds.since, to: began };
          const uids = total ? (await searchUids(bounds)).sort((a, b) => a - b) : [];
          const cap = incrementalBatchMax();
          out.backlog = Math.max(0, uids.length - cap);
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
          out.fetchMode = plan.mode;
          if (plan.mode === "incremental") {
            whole = { kind: "chain", from: checkpoint?.at ?? began, to: began };
            out.backlog = plan.remaining;
            await fetchUids(plan.uids);
          } else if (total) {
            // First run (or mailbox recreated): backfill the newest `limit`.
            const uids = (await searchUids({ all: true })).sort((a, b) => a - b);
            // 收件箱比这一批多的：没读的里面最新那封以后的，才算读全了。
            // 不看读到的最早那封：从别的文件夹挪进来的旧信也在这一批里，照它算会多说几个月
            const left = uids.slice(0, -limit).slice(-50);
            let from = new Date(0);
            if (left.length) for await (const m of client.fetch(left, { uid: true, internalDate: true }, { uid: true })) from = new Date(Math.max(from.getTime(), new Date(m.internalDate ?? began).getTime()));
            await fetchUids(uids.slice(-limit));
            whole = { kind: "chain", restart: true, from, to: began };
          } else {
            setMailLiveTotal(0);
            whole = { kind: "chain", restart: true, from: new Date(0), to: began };
          }
        }

        // 一封没读就停了：不记，不然会当成都读过
        const cutShort = (gone || out.stopped) && maxUidSeen === 0;
        if (moves && uidValidity && !cutShort && (maxUidSeen > 0 || !checkpoint)) {
          await saveMailCheckpoint(db, key, {
            uidValidity,
            lastUid:
              maxUidSeen ||
              // Nothing taken: start from just below the next UID.
              Math.max(0, Number(mailbox?.uidNext ?? 1) - 1),
          });
        }
        out.empty = !total;
        const readAll = whole && !gone && !out.stopped && !out.backlog;
        if (whole && readAll && !unreadOnly) await noteCoverage(db, { mailboxId: mailBoxId(account), ...whole });
        // 只拉未读的：已读过的信被跳过去了，这一段不能算拉全，从现在另起一段
        else if (moves && unreadOnly) await noteCoverage(db, { mailboxId: mailBoxId(account), kind: "chain", restart: true, from: began, to: began });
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
    return { ...out, ok: true };
  } catch (err) {
    // Never store or return the authorization code, even inside a server message.
    let message = explainMailError(err, pass, user, host);
    if (connected && mailErrorKind(message) === "other") {
      // Logged in fine; something broke while reading or saving mail.
      message = `拉取失败：${message.replace(/^连接失败：/, "")}`;
    }
    return { ...out, message };
  }
}

/**
 * 读邮件：启用的邮箱一个接一个登录去读（v3.4.0，同一时间只开一个连接），每个邮箱
 * 各记读到哪、各自暂停；一个失败不影响后面的。整次拉取记一条 sync_runs，
 * 每个邮箱的结果在操作记录 mail.sync 的 diff.mailboxes 里。
 */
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
    /** v3.4.0 只读这一个；不给 = 启用的都读 */
    mailboxId?: string;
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
  const only = opts?.mailboxId;
  if (only) {
    const one = mailAccounts().find((a) => a.id === only);
    const why = !one
      ? "找不到这个邮箱，可能已经删掉了"
      : !one.enabled
        ? "这个邮箱已停用，先在「设置 → 数据接入」启用"
        : !isReadyMailAccount(one)
          ? "这个邮箱还没填授权码"
          : null;
    if (why) return { ok: false as const, runStatus: "skipped" as const, message: why };
  }
  const targets = () => mailAccounts().filter(isReadyMailAccount).filter((a) => !only || a.id === only);
  // Scheduled pulls wait until a manual pull works, the mailbox is saved again or the board restarts.
  const isPaused = (id: string) => mode !== "manual" && Boolean(mailAuthPause(id));
  const before = targets();
  if (before.length && before.every((a) => isPaused(a.id))) {
    return {
      ok: false as const,
      paused: true as const,
      runStatus: "skipped" as const,
      message: `邮箱${PAUSED_MSG}`,
    };
  }
  return withSyncLock("mail_sync", async () => {
    const run = await startSyncRun(db, { kind: "mail_sync", mode });
    const accounts = targets();
    if (!accounts.length) {
      // 只拉一个邮箱、排队等着的时候它被删掉或停用了
      const message = only ? "这个邮箱刚被删掉或停用，没有拉" : NO_MAILBOX_MSG;
      await finishSyncRun(db, run.id, { status: "failed", error: message });
      return {
        ok: false as const,
        runId: run.id,
        runStatus: "failed" as const,
        message,
      };
    }

    const limit = Math.min(
      Math.max(opts?.limit || mailPublicStatus().syncLimit, 1),
      100,
    );
    const labels = mailAccountLabels();
    // 只设了一个邮箱时，错误里不带是哪个
    const several = labels.size > 1;
    const sum = { fetched: 0, inserted: 0, duplicates: 0, processed: 0, outside: 0, backlog: 0 };
    const tally: ProcessTally = { recognized: 0, review: 0, ignored: 0 };
    const outcomes: MailboxOutcome[] = [];
    let last: PullResult | null = null;
    let stopped = false;
    let swept = 0;
    beginMailLive(run.id);

    try {
      for (const [i, snapshot] of accounts.entries()) {
        const label = labels.get(snapshot.id) ?? "邮箱";
        const none = { id: snapshot.id, label, fetched: 0, inserted: 0, duplicates: 0 };
        if (isPaused(snapshot.id)) {
          outcomes.push({ ...none, ok: false, paused: true, message: mailAuthPause(snapshot.id)?.message, errorKind: "auth" });
          continue;
        }
        if (stopped || mailStopRequested()) {
          stopped = true;
          outcomes.push({ ...none, ok: true, skipped: true });
          continue;
        }
        // 前面的在读时，这个可能刚被停用、删掉或换了授权码
        const account = targets().find((a) => a.id === snapshot.id);
        if (!account) continue;
        if (several) setMailLiveMailbox({ id: account.id, label, index: i + 1, count: accounts.length });

        const r = await pullMailbox(db, account, { limit, range, unreadOnly, win: win?.ok ? win : null, runId: run.id });
        last = r;
        sum.fetched += r.fetched;
        sum.inserted += r.inserted;
        sum.duplicates += r.duplicates;
        sum.outside += r.outside;
        sum.backlog += r.backlog;
        if (r.stopped) stopped = true;
        const errorKind = r.ok ? null : mailErrorKind(r.message);
        outcomes.push({
          ...none,
          ok: r.ok,
          fetched: r.fetched,
          inserted: r.inserted,
          duplicates: r.duplicates,
          ...(r.ok ? {} : { message: r.message, errorKind }),
        });
        if (r.ok) setMailAuthPause(account.id, null);
        else if (errorKind === "auth" && mailAccounts().find((a) => a.id === account.id)?.savedAt === account.savedAt) {
          setMailAuthPause(account.id, r.message!);
        }

        // 读完一个就处理一个：后面的邮箱出错，前面的已经进来了
        if (opts?.process !== false) {
          for (const id of r.insertedIds) {
            const result = await processSourceRecord(db, id);
            if (!result.ok) continue;
            sum.processed += 1;
            const action = "action" in result ? result.action : null;
            if (action === "order_created" || action === "order_updated" || action === "order_known") tally.recognized += 1;
            else if (action === "review_enqueued") tally.review += 1;
            else if (action === "ignored") tally.ignored += 1;
          }
        }
      }

      const read = outcomes.filter((o) => !o.paused && !o.skipped);
      const failed = read.filter((o) => !o.ok);
      const allFailed = read.length > 0 && failed.length === read.length;
      if (!allFailed && opts?.process !== false) {
        // G4: also drain backlog left pending/processing/failed from prior crashes.
        const sweep = await sweepUnprocessedSources(db, {
          limit: Math.max(limit, 20),
          actor: "mail_job",
        });
        swept = sweep.processed;
        // 快递信常比发货邮件先到：这次建好的包裹，回头把队列里的信并进去
        await settleReviews(db).catch((err) => console.warn("[邮件] 核实队列没收拾成，下次再试：", err instanceof Error ? err.message : err));
      }

      // 数在收拾完核实队列之后：刚归上的就算认出来了
      const counts = await countsOfRun(db, run.id);
      const line = (o: MailboxOutcome) => (several ? `${o.label}：${o.message || "拉取失败"}` : o.message || "拉取失败");
      const errorText = failed.map(line).join("；");
      const source = accounts.length === 1 ? mailSourceOf(accounts[0]!.provider) : "mail";
      await db.insert(auditLogs).values({
        actor: "mail_job",
        action: "mail.sync",
        objectType: "sync_run",
        objectId: run.id,
        summary: `同步 ${accounts.length === 1 ? source : `${read.length} 个邮箱`} fetched=${sum.fetched} inserted=${sum.inserted} dup=${sum.duplicates} processed=${sum.processed} swept=${swept}${failed.length ? ` failed=${failed.length}` : ""}`,
        diff: {
          ...(accounts.length === 1 ? { host: accounts[0]!.host, user: labels.get(accounts[0]!.id) } : {}),
          fetched: sum.fetched,
          inserted: sum.inserted,
          duplicates: sum.duplicates,
          processed: sum.processed,
          recognized: tally.recognized,
          review: tally.review,
          ignored: tally.ignored,
          swept,
          mode,
          fetchMode: last?.fetchMode,
          range,
          window: win?.ok ? opts?.window : undefined,
          unreadOnly,
          stopped,
          backlog: sum.backlog,
          outside: sum.outside,
          mailboxes: outcomes,
        },
      });

      const runStatus = allFailed
        ? ("failed" as const)
        : failed.length || stopped
          ? ("partial" as const)
          : ("ok" as const);
      await finishSyncRun(db, run.id, {
        status: runStatus,
        total: sum.fetched,
        synced: sum.inserted,
        failed: failed.length,
        skipped: sum.duplicates,
        error: errorText || (stopped ? MAIL_STOPPED_MESSAGE : undefined),
      });

      const base = {
        runId: run.id,
        fetched: sum.fetched,
        inserted: sum.inserted,
        duplicates: sum.duplicates,
        processed: sum.processed,
        source,
        mailboxes: outcomes,
      };
      if (allFailed) return { ...base, ok: false as const, runStatus: "failed" as const, message: errorText };
      return {
        ...base,
        ok: true as const,
        runStatus,
        recognized: tally.recognized,
        review: tally.review,
        counts,
        swept,
        fetchMode: last?.fetchMode ?? ("initial" as const),
        backlog: sum.backlog,
        stopped,
        outside: sum.outside,
        failedMailboxes: failed.length,
        message: failed.length ? errorText : accounts.length === 1 && last?.empty ? "收件箱为空" : undefined,
      };
    } catch (err) {
      // 读信的错误在 pullMailbox 里已经接住；到这里的是处理邮件或写库出错
      const message = `拉取失败：${redactSecrets(err instanceof Error ? err.message : String(err), accounts).slice(0, 200)}`;
      await finishSyncRun(db, run.id, {
        status: "failed",
        total: sum.fetched,
        synced: sum.inserted,
        failed: 1,
        skipped: sum.duplicates,
        error: message,
      });
      return {
        ok: false as const,
        runId: run.id,
        runStatus: "failed" as const,
        fetched: sum.fetched,
        inserted: sum.inserted,
        duplicates: sum.duplicates,
        processed: sum.processed,
        mailboxes: outcomes,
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
  let client: ImapFlow | null = null;
  try {
    client = await connectMail({ host: input.host, port: input.port, user: input.user, pass: input.authCode, timeoutMs: input.timeoutMs ?? 15_000 });
    const box = await client.mailboxOpen("INBOX", { readOnly: true });
    const total = box?.exists ?? 0;
    await client.logout().catch(() => {});
    return { ok: true, message: `登录成功，收件箱有 ${total} 封邮件。`, total, ms: Date.now() - started };
  } catch (err) {
    try {
      client?.close();
    } catch {
      /* already closed */
    }
    return { ok: false, message: explainMailError(err, input.authCode, input.user, input.host), ms: Date.now() - started };
  }
}

const countCache = new Map<string, { at: number; count: number }>();
const COUNT_TTL_MS = 60_000;

/** 登录一个邮箱，数一段日期里有几封。 */
async function countOneMailbox(
  account: ReadyMailAccount,
  win: { fromMs: number; toMs: number },
  input: { window: MailWindow; unreadOnly?: boolean },
): Promise<{ ok: true; count: number; cached: boolean } | { ok: false; message: string }> {
  const { host, user, authCode, port } = account;
  const hostCheck = await checkMailHostAllowed(host);
  if (!hostCheck.ok) return { ok: false, message: hostCheck.message };
  const key = `${host}|${user}|${input.window.from}|${input.window.to}|${input.unreadOnly ? 1 : 0}`;
  const hit = countCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < COUNT_TTL_MS) return { ok: true, count: hit.count, cached: true };
  let client: ImapFlow | null = null;
  try {
    client = await connectMail({ host, port, user, pass: authCode, timeoutMs: 15_000 });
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
      client?.close();
    } catch {
      /* already closed */
    }
    return { ok: false, message: explainMailError(err, authCode, user, host) };
  }
}

/**
 * v2.34.0 「预计拉取约 N 封」: log in, search the window's days, count.
 * IMAP searches whole days, so the number is approximate. Cached a minute
 * per mailbox and window so moving around the calendar does not keep logging
 * in. v3.4.0: 几个邮箱一个接一个数、加起来；登录失败暂停中的不去试，免得被锁。
 */
export async function countMailWindow(input: {
  window: MailWindow;
  unreadOnly?: boolean;
  nowMs?: number;
  mailboxId?: string;
}): Promise<{ ok: true; count: number; cached: boolean; missing: number } | { ok: false; message: string }> {
  const win = checkWindow(input.window, input.nowMs ?? Date.now());
  if (!win.ok) return { ok: false, message: win.message };
  const accounts = mailAccounts()
    .filter(isReadyMailAccount)
    .filter((a) => !input.mailboxId || a.id === input.mailboxId);
  if (!accounts.length) return { ok: false, message: "还没设置邮箱" };
  let count = 0;
  let cached = true;
  let missing = 0;
  let message = "";
  for (const a of accounts) {
    const pause = mailAuthPause(a.id);
    const r = pause ? { ok: false as const, message: pause.message } : await countOneMailbox(a, win, input);
    if (r.ok) {
      count += r.count;
      cached &&= r.cached;
    } else {
      missing += 1;
      message ||= r.message;
    }
  }
  return missing === accounts.length ? { ok: false, message } : { ok: true, count, cached, missing };
}

export function resetMailCountCache() {
  countCache.clear();
}

function redactToken(text: string, value: string): string {
  if (!value || value.length < 4) return text;
  return text.split(value).join("***");
}

/** 去掉授权码，连同登录时用到的几种 base64 写法。 */
function redactSecret(raw: string, secret: string, user?: string): string {
  let out = raw.split(secret).join("***");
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
    out = redactToken(out, f);
    out = redactToken(out, f.replace(/=+$/, ""));
  }
  return out;
}

function redactSecrets(raw: string, accounts: ReadyMailAccount[]): string {
  return accounts.reduce((text, a) => redactSecret(text, a.authCode, a.user), raw);
}

/** Turn an IMAP / network error into a hint the user can act on. */
export function explainMailError(err: unknown, secret?: string, user?: string, host?: string) {
  const e = err as { message?: string; code?: string; authenticationFailed?: boolean; responseText?: string };
  let raw = String(e?.responseText || e?.message || err || "");
  const icloudName = host?.toLowerCase() === ICLOUD_HOST ? user?.split("@")[0] : undefined;
  if (secret) raw = redactSecret(raw, secret, user);
  if (secret && icloudName) raw = redactSecret(raw, secret, icloudName);
  // 服务器的回话里可能带着完整地址；页面和日志里只留打码的
  if (user) raw = raw.replace(new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), () => maskMailUser(user) ?? "***");
  if (icloudName) raw = redactToken(raw, icloudName);
  raw = raw.slice(0, 200);
  if (isAuthError({ authenticationFailed: e?.authenticationFailed, message: raw })) {
    const p = providerForHost(host);
    const said = raw ? `（${raw}）` : "";
    if (p && !p.supported) return `登录失败：${p.note ?? `${p.name}现在接不了。`}${said}`;
    const what = !p || takesPassword(p.id) ? "邮箱、授权码或密码不对" : "邮箱或授权码不对（注意要填授权码，不是邮箱登录密码）";
    return `登录失败：${what}，并确认邮箱已开启 IMAP。${p?.note ?? ""}${said}`;
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(String(e?.code) + raw)) {
    return `找不到邮件服务器，请检查服务器地址或网络。（${raw}）`;
  }
  if (/ETIMEDOUT|timeout|ECONNREFUSED|ECONNRESET/i.test(String(e?.code) + raw)) {
    return `连不上邮件服务器（超时或被拒绝），请检查网络、服务器地址和端口。（${raw}）`;
  }
  return `连接失败：${raw || "未知原因"}`;
}
