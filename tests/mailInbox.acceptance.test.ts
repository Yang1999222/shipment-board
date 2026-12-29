/**
 * 「收到的邮件」的验收（v3.15.0）：从需求写。真的起看板服务，连本机的假 IMAP（真 TLS、真命令），全走接口。
 * 邮箱、订单、信都是编的。
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putMail, shippedMail, startFakeImap } from "./helpers/fakeImap.ts";
import { startTestServer, type TestServer } from "./server/helpers/testServer.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const ADMIN = "acceptance-admin-password";
const HELPER = "acceptance-helper-pass-8";
const USER = "demo-inbox@example.com";
let dir: string;
let imap: Awaited<ReturnType<typeof startFakeImap>>;
let server: TestServer;

async function call(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await fetch(server.base + path, { method, headers: { connection: "close", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie, origin: server.base } : { "X-Board-Token": ADMIN }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as Any;
  return { status: res.status, json, cookie: (res.headers.get("set-cookie") || "").split(";")[0]! };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wuliu-mail-inbox-"));
  imap = await startFakeImap();
  writeFileSync(join(dir, "ca.pem"), imap.cert);
  server = await startTestServer({
    name: "mail-inbox",
    env: { BOARD_API_TOKEN: ADMIN, NODE_EXTRA_CA_CERTS: join(dir, "ca.pem"), MAIL_ALLOW_PRIVATE_HOST: "1", MAIL_PROVIDER: "", MAIL_USER: "", MAIL_AUTH_CODE: "", MAIL_IMAP_HOST: "", MAIL_IMAP_PORT: "" },
  });
});
afterAll(async () => {
  await server?.stop();
  await imap?.close();
  rmSync(dir, { recursive: true, force: true });
});

it("拉完看得到每一封、能标记、无关的点了有用回邮箱只读那一封、没拉过的日子写得出、帮手一概看不到", async () => {
  const box = imap.add(USER, "demoAuthCodeInbox");
  const no = "304-7654321-1000001";
  putMail(box, shippedMail("ship", no, "Acme Kettle"));
  const quiet = putMail(box, { id: "quiet", subject: "DEMO weekly", body: "Demo newsletter" });
  putMail(box, { id: "news", subject: "DEMO news", body: "Demo newsletter" });
  expect((await call("PUT", "/api/settings/mail", { provider: "custom", user: USER, host: "127.0.0.1", port: imap.port, authCode: "demoAuthCodeInbox" })).status).toBeLessThan(300);

  const pulled = await call("POST", "/api/mail/sync", {});
  expect(pulled.json.counts).toEqual({ known: 1, review: 0, missed: 0, payment: 0, failed: 0, other: 2 });

  const inbox = await call("GET", "/api/mail/inbox?run=last");
  expect(inbox.json).toMatchObject({ ok: true, counts: pulled.json.counts, mails: [{ state: "known", orders: [{ no }] }] });
  expect(JSON.stringify(inbox.json)).not.toContain(USER);
  const other = (await call("GET", "/api/mail/inbox?state=other")).json.mails as Any[];
  expect(other.map((m) => m.ref.subject).sort()).toEqual(["DEMO news", "DEMO weekly"]);
  const target = other.find((m) => m.ref.subject === "DEMO weekly");

  // 点了有用：只读这一封，不动邮箱里已读未读，下次拉信也不会漏
  box.fetched.length = 0;
  const useful = await call("POST", `/api/mail/sources/${target.ref.id}/useful`, {});
  expect(useful.json).toMatchObject({ ok: true, state: "review" });
  expect(box.fetched).toEqual([quiet]);
  expect(box.mails.every((m) => !m.seen)).toBe(true);

  // 认不出的那封，直接选是哪一单
  const news = other.find((m) => m.ref.subject === "DEMO news");
  const marked = await call("POST", "/api/mail/marks", { ids: [news.ref.id], mark: "todo", note: "问一下" });
  expect(marked.json).toMatchObject({ ok: true, undo: { before: [{ id: news.ref.id, mark: null }] } });
  expect((await call("GET", "/api/tasks")).json.tasks.filter((t: Any) => t.source === "mail")).toHaveLength(1);
  expect((await call("POST", "/api/mail/marks/undo", marked.json.undo)).json.ok).toBe(true);
  expect((await call("GET", "/api/tasks")).json.tasks.filter((t: Any) => t.source === "mail")).toHaveLength(0);
  const orderId = inbox.json.mails[0].orders[0].id;
  expect((await call("POST", `/api/mail/sources/${news.ref.id}/move`, { orderId })).json).toMatchObject({ ok: true, left: [] });

  // 收件箱第一次就读全了：最近 90 天都算拉过
  expect((await call("GET", "/api/mail/coverage")).json).toMatchObject({ ok: true, mailboxes: [{ gaps: [], unsure: [] }] });

  // 记住、取消
  expect((await call("POST", "/api/mail/senders", { mailId: news.ref.id, rule: "useless" })).status).toBe(409);
  expect((await call("POST", "/api/mail/senders", { mailId: news.ref.id, rule: "useful" })).json.ok).toBe(true);
  expect((await call("GET", "/api/mail/senders")).json.senders).toMatchObject([{ address: "news@example.com", rule: "useful" }]);
  expect((await call("DELETE", "/api/mail/senders", { address: "news@example.com" })).json.ok).toBe(true);

  // 主界面的「立即同步」拉到新信，也带回这一次认出几封；没有新信的不带
  putMail(box, shippedMail("ship-2", "304-7654321-1000002", "Acme Mug"));
  const daily = (await call("POST", "/api/sync/daily", {})).json;
  expect(daily.mail).toMatchObject({ runId: expect.any(String), counts: { known: 1, other: 0 } });
  expect((await call("GET", `/api/mail/inbox?run=${daily.mail.runId}`)).json.mails).toHaveLength(1);
  expect((await call("POST", "/api/sync/daily", {})).json).not.toHaveProperty("mail");

  // 帮手和普通成员都看不到、点不了
  const tries: [string, string, unknown?][] = [["GET", "/api/mail/inbox"], ["GET", "/api/mail/coverage"], ["GET", "/api/mail/senders"], ["POST", "/api/mail/senders", { mailId: news.ref.id, rule: "useful" }], ["POST", "/api/mail/marks", { ids: [news.ref.id], mark: "todo" }], ["POST", "/api/mail/marks/undo", marked.json.undo], ["POST", `/api/mail/sources/${news.ref.id}/useful`, {}], ["POST", `/api/mail/sources/${news.ref.id}/move`, { orderId }]];
  for (const role of ["helper", "member"]) {
    expect((await call("POST", "/api/members", { name: `Mia ${role}`, password: HELPER, role })).status).toBe(201);
    const { cookie } = await call("POST", "/api/session", { name: `Mia ${role}`, password: HELPER }, "none=1");
    expect(cookie).toContain("board_session=");
    for (const [m, p, b] of tries) expect([role, m, p, (await call(m, p, b, cookie)).status]).toEqual([role, m, p, 403]);
  }
}, 60_000);
