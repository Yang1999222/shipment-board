/** v3.15 「收到的邮件」。全部只给管理员：标题、正文里可能写着金额和私事。收发格式见 shared/contracts/mailInbox.ts。 */
import type { MailInboxQuery } from "../../shared/contracts/mailInbox.ts";
import { MAIL_MARKS, MAIL_STATES } from "../../shared/domain/mailInbox.ts";
import { readBody, send } from "../http/respond.ts";
import type { Route } from "../http/router.ts";
import { currentActor } from "../identity.ts";
import { checkRateLimit } from "../rateLimit.ts";
import { backfillOrderRates } from "../services/bill.ts";
import { mailInbox } from "../services/mailInbox/list.ts";
import { markMails, undoMarks } from "../services/mailInbox/marks.ts";
import { dropSender, listSenders, saveSender } from "../services/mailInbox/senders.ts";
import { mailCoverage } from "../services/mailIngest/coverage.ts";
import { moveMail } from "../services/mailIngest/move.ts";
import { mailIsUseful } from "../services/mailIngest/useful.ts";

const body = async (req: Parameters<typeof readBody>[0]) => ((await readBody(req)) ?? {}) as Record<string, unknown>;
const one = <T extends string>(v: string | null, all: readonly T[]): T | undefined => all.find((x) => x === v);

export const mailInboxRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/mail/inbox",
    role: "admin",
    handle: async ({ res, db, url }) => {
      const get = (k: string) => url.searchParams.get(k) || undefined;
      const query: MailInboxQuery = { id: get("id"), state: one(url.searchParams.get("state"), MAIL_STATES), mark: one(url.searchParams.get("mark"), MAIL_MARKS), run: get("run"), mailbox: get("mailbox"), q: get("q"), after: get("after"), limit: Number(get("limit")) || undefined };
      send(res, 200, await mailInbox(db, query));
    },
  },
  { method: "GET", pattern: "/api/mail/coverage", role: "admin", handle: async ({ res, db }) => send(res, 200, await mailCoverage(db)) },
  {
    method: "POST",
    pattern: "/api/mail/marks",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const done = await markMails(db, await body(req), currentActor());
      send(res, done.ok ? 200 : 400, done);
    },
  },
  {
    method: "POST",
    pattern: "/api/mail/marks/undo",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const done = await undoMarks(db, await body(req), currentActor());
      send(res, done.ok ? 200 : 400, done);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/mail\/sources\/([^/]+)\/useful$/,
    role: "admin",
    handle: async ({ res, db, match }) => {
      // 可能要登录邮箱，和「预计几封」用同一个限次
      const limited = checkRateLimit("mail_count", currentActor());
      if (!limited.ok) {
        res.setHeader("Retry-After", String(limited.retryAfterSec));
        return send(res, 429, { ok: false, code: "bad", message: limited.message });
      }
      const done = await mailIsUseful(db, match[1]!, currentActor());
      if (done.ok) void backfillOrderRates(db);
      send(res, done.ok ? 200 : 409, done);
    },
  },
  {
    method: "POST",
    pattern: /^\/api\/mail\/sources\/([^/]+)\/move$/,
    role: "admin",
    handle: async ({ req, res, db, match }) => {
      const done = await moveMail(db, match[1]!, (await body(req)).orderId, currentActor());
      if (done.ok) void backfillOrderRates(db);
      send(res, done.ok ? 200 : 409, done);
    },
  },
  { method: "GET", pattern: "/api/mail/senders", role: "admin", handle: async ({ res, db }) => send(res, 200, await listSenders(db)) },
  {
    method: "POST",
    pattern: "/api/mail/senders",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const done = await saveSender(db, await body(req), currentActor());
      send(res, done.ok ? 200 : 409, done);
    },
  },
  {
    method: "DELETE",
    pattern: "/api/mail/senders",
    role: "admin",
    handle: async ({ req, res, db }) => {
      const done = await dropSender(db, (await body(req)).address, currentActor());
      send(res, done.ok ? 200 : 404, done);
    },
  },
];
