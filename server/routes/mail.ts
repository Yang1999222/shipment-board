/** mail routes (moved verbatim from the old server/index.ts if-chain). */
import type { MailRefs } from "../../shared/contracts/mailRef.ts";
import { MAIL_REFS_MAX } from "../../shared/domain/mailLinks.ts";
import { currentActor, currentIdentity } from "../identity.ts";
import type { Route } from "../http/router.ts";
import { readBody, send } from "../http/respond.ts";
import {
  extractMail,
} from "../../src/domain/extract.ts";
import {
  checkRateLimit,
} from "../rateLimit.ts";
import {
  enqueueDeferredInbound,
} from "../services/deferredInbounds.ts";
import { backfillOrderRates } from "../services/bill.ts";
import {
  classifySourceMail,
  getSourceRecord,
  importManualSources,
  listSourceRecords,
  mailPublicStatus,
  mailState,
  requestMailStop,
  processSourceRecord,
  splitImportBlocks,
  syncMailInbox,
  countMailWindow,
  mailDayCounts,
  MAIL_PULL_RANGES,
  type MailPullRange,
} from "../services/mailIngest.ts";
import { mailRefs, mailsOfOrders } from "../services/mailIngest/mailRefs.ts";
import { needsOfSources } from "../services/mailIngest/needsRead.ts";
import { listMailForSample, mailSample } from "../services/mailSample.ts";
import { isUuid } from "../services/trash.ts";
import { checkWindow } from "../../src/domain/mailWindow.ts";
import {
  isWriteFrozen,
} from "../services/writeFreeze.ts";

function adminOnly(res: Parameters<Route["handle"]>[0]["res"]): boolean {
  if (currentIdentity().role === "admin") return false;
  send(res, 403, { ok: false, code: "admin_only", message: "只有管理员能执行此操作" });
  return true;
}

export const mailRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/mail/status",
    handle: async ({ res }) => {
      send(res, 200, { ok: true, mail: mailPublicStatus() });
      return;
    },
  },
  {
    // v2.20.0 邮件接入状态卡片
    method: "GET",
    pattern: "/api/mail/state",
    handle: async ({ res, db }) => {
      send(res, 200, await mailState(db));
      return;
    },
  },
  {
    // v3 复制脱敏样本：选邮件
    method: "GET",
    pattern: "/api/mail/samples",
    role: "admin",
    handle: async ({ res, db, url }) => {
      send(res, 200, { ok: true, mails: await listMailForSample(db, url.searchParams.get("q") || "") });
    },
  },
  {
    // 只读；要替换的词放正文里，不进地址栏和访问日志
    method: "POST",
    pattern: /^\/api\/mail\/samples\/([^/]+)$/,
    role: "admin",
    handle: async ({ req, res, db, match }) => {
      const body = (await readBody(req)) as { extra?: unknown };
      const extra = Array.isArray(body?.extra) ? body.extra.filter((x): x is string => typeof x === "string") : [];
      const sample = isUuid(match[1]) ? await mailSample(db, match[1], extra) : null;
      if (!sample) return send(res, 404, { ok: false, message: "找不到这封邮件，可能已经清理了" });
      send(res, 200, { ok: true, ...sample });
    },
  },
  {
    method: "POST",
    pattern: "/api/mail/sync/stop",
    handle: async ({ res }) => {
      const stopping = requestMailStop();
      send(res, 200, {
        ok: true,
        stopping,
        message: stopping ? "正在停止：读完手上这一批就停" : "现在没有在拉取邮件",
      });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/source-records",
    handle: async ({ req, res, db }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const processFlag =
        body.process === undefined ? true : Boolean(body.process);
      const items: {
        subject?: string;
        text: string;
        from?: string;
        externalId?: string;
      }[] = [];

      if (Array.isArray(body.items)) {
        for (const raw of body.items) {
          if (!raw || typeof raw !== "object") continue;
          const it = raw as Record<string, unknown>;
          const text =
            typeof it.text === "string"
              ? it.text
              : typeof it.bodyText === "string"
                ? it.bodyText
                : "";
          if (!text.trim()) continue;
          items.push({
            subject: typeof it.subject === "string" ? it.subject : undefined,
            text,
            from: typeof it.from === "string" ? it.from : undefined,
            externalId:
              typeof it.externalId === "string" ? it.externalId : undefined,
          });
        }
      } else {
        const text =
          typeof body.text === "string"
            ? body.text
            : typeof body.bodyText === "string"
              ? body.bodyText
              : "";
        const subject =
          typeof body.subject === "string" ? body.subject : undefined;
        const from = typeof body.from === "string" ? body.from : undefined;
        const externalId =
          typeof body.externalId === "string" && body.externalId.trim() ? body.externalId : undefined;
        // One identified mail (subject or externalId): kept whole, with its id,
        // so pushing it again — alone or in `items` — is a duplicate.
        const split =
          body.split !== false && !subject && !externalId
            ? splitImportBlocks(text)
            : text.trim()
              ? [text.trim()]
              : [];
        for (const block of split) {
          items.push({ subject, text: block, from, externalId: split.length === 1 ? externalId : undefined });
        }
      }

      const result = await importManualSources(db, {
        items,
        process: processFlag,
        actor: "manual_import",
      });
      send(res, result.ok ? 200 : 400, result);
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/mail/classify",
    handle: async ({ req, res }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const subject =
        typeof body.subject === "string" ? body.subject : "";
      const from = typeof body.from === "string" ? body.from : undefined;
      const bodyText =
        typeof body.bodyText === "string"
          ? body.bodyText
          : typeof body.text === "string"
            ? body.text
            : "";
      const classification = classifySourceMail({
        subject,
        from,
        bodyText,
      });
      send(res, 200, {
        ok: true,
        classification,
        engine: "rules",
      });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/mail/extract",
    handle: async ({ req, res }) => {
      const body = (await readBody(req)) as Record<string, unknown>;
      const subject =
        typeof body.subject === "string" ? body.subject : "";
      const from = typeof body.from === "string" ? body.from : undefined;
      const bodyText =
        typeof body.bodyText === "string"
          ? body.bodyText
          : typeof body.text === "string"
            ? body.text
            : "";
      const linkHosts = typeof body.linkHosts === "string" ? body.linkHosts : undefined;
      const extract = extractMail({ subject, from, linkHosts, bodyText });
      send(res, 200, { ok: true, extract });
      return;
    },
  },
  {
    method: "POST",
    pattern: "/api/mail/sync",
    handle: async ({ req, res, db }) => {
      const limited = checkRateLimit("mail_sync");
      if (!limited.ok) {
        send(res, 429, { ok: false, message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      const limit =
        typeof body.limit === "number" ? body.limit : undefined;
      const processFlag =
        body.process === undefined ? true : Boolean(body.process);
      const mode = String(body.mode || "manual");
      const range =
        typeof body.range === "string" && (MAIL_PULL_RANGES as string[]).includes(body.range)
          ? (body.range as MailPullRange)
          : undefined;
      const unreadOnly = body.unreadOnly === true;
      const mailboxId = typeof body.mailboxId === "string" && body.mailboxId ? body.mailboxId.slice(0, 40) : undefined;
      const window =
        range === "window" && typeof body.from === "string" && typeof body.to === "string"
          ? { from: body.from, to: body.to }
          : undefined;
      if (range === "window") {
        const check = checkWindow(window, Date.now());
        if (!check.ok) {
          send(res, 400, { ok: false, message: check.message, reason: check.reason });
          return;
        }
      }
      if (isWriteFrozen()) {
        const row = await enqueueDeferredInbound(db, "mail_sync", {
          limit,
          process: processFlag,
          mode,
          range,
          window,
          unreadOnly,
          mailboxId,
        });
        send(res, 202, {
          ok: true,
          deferred: true,
          message: "停写中：邮件同步已入队，解冻后补偿执行",
          deferredId: row.id,
        });
        return;
      }
      const result = await syncMailInbox(db, {
        limit,
        process: processFlag,
        mode,
        range,
        window,
        unreadOnly,
        mailboxId,
      });
      // 拉到旧信会补上金额和以前的下单日期：在后台取那几天的汇率
      if (result.ok) void backfillOrderRates(db);
      send(res, result.ok ? 200 : 503, result);
      return;
    },
  },
  {
    // v2.34.0 「预计拉取约 N 封」 for a chosen window (logs in, counts, logs out).
    method: "POST",
    pattern: "/api/mail/count",
    handle: async ({ req, res }) => {
      const limited = checkRateLimit("mail_count", currentActor());
      if (!limited.ok) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        send(res, 429, { ok: false, code: "rate_limited", message: limited.message });
        return;
      }
      const body = (await readBody(req)) as Record<string, unknown>;
      if (typeof body.from !== "string" || typeof body.to !== "string") {
        send(res, 400, { ok: false, message: "缺少拉取范围" });
        return;
      }
      const r = await countMailWindow({
        window: { from: body.from, to: body.to },
        unreadOnly: body.unreadOnly === true,
        mailboxId: typeof body.mailboxId === "string" && body.mailboxId ? body.mailboxId : undefined,
      });
      send(res, 200, r);
      return;
    },
  },
  {
    // v2.34.0 日历圆点: days that brought forwarder mail.
    method: "GET",
    pattern: "/api/mail/days",
    handle: async ({ res, url, db }) => {
      const days = await mailDayCounts(db, url.searchParams.get("from") || "", url.searchParams.get("to") || "");
      send(res, 200, { ok: true, days });
      return;
    },
  },
  {
    method: "GET",
    pattern: "/api/mail/sources",
    handle: async ({ res, url, db }) => {
      if (adminOnly(res)) return;
      const rows = await listSourceRecords(db, {
        limit: Number(url.searchParams.get("limit") || 50) || 50,
        status: url.searchParams.get("status") || undefined,
      });
      send(res, 200, { ok: true, sources: rows });
      return;
    },
  },
  {
    // v3.9 看板里提到的信：标题、发件人、怎么打开。没标 helper，帮手一律 403（标题里可能写着金额）
    method: "GET",
    pattern: "/api/mail/refs",
    handle: async ({ res, url, db }) => {
      const ids = (key: string) => [...new Set((url.searchParams.get(key) || "").split(",").filter(isUuid))].slice(0, MAIL_REFS_MAX);
      const [mails, orders] = await Promise.all([mailRefs(db, ids("mails")), mailsOfOrders(db, ids("orders"))]);
      send(res, 200, { ok: true, mails: Object.fromEntries(mails), orders: Object.fromEntries(orders) } satisfies MailRefs);
    },
  },
  {
    method: "GET",
    pattern: /^\/api\/mail\/sources\/([^/]+)$/,
    handle: async ({ res, db, match }) => {
      const mailSourceOne = match;
      // 付款通知、没认出来的，存着的正文只给管理员看
      const row = await getSourceRecord(db, mailSourceOne[1]!, { all: currentIdentity().role === "admin" });
      if (!row) {
        send(res, 404, { ok: false, message: "来源记录不存在" });
        return;
      }
      // 要你办的信最容易被冒充：不管从哪儿打开，页面都照这个写提醒
      send(res, 200, { ok: true, source: { ...row, needs: (await needsOfSources(db, [row.id])).has(row.id) } });
      return;
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/mail\/sources\/([^/]+)\/process$/,
    handle: async ({ res, db, match }) => {
      const mailProcess = match;
      const result = await processSourceRecord(db, mailProcess[1]!);
      send(res, result.ok ? 200 : 404, result);
      return;
    },
  },
];
