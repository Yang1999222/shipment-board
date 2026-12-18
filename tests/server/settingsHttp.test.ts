/**
 * Live HTTP: 设置 API and 数据接入 (v1.5.0).
 *   - A plain mailbox / code saved by v1.x is deleted at start. Since v2.27.0
 *     the page takes the mailbox again (sealed, write-only; tests/server/mailSettings.test.ts).
 *   - Data comes in through the API, the way a script would send it.
 *   - The wizard flag and automatic 查件 interval still work.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";

const CODE = "MAILCODE-q8w3e1";

describe("settings API and 数据接入 over HTTP", () => {
  let server: TestServer | null = null;
  let base = "";

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* keep {} */
    }
    return { status: res.status, text, json };
  }

  beforeAll(async () => {
    const env: Record<string, string | undefined> = { TRACK_PROVIDER: "mock" };
    for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE", "MAIL_IMAP_HOST", "MAIL_IMAP_PORT"]) env[k] = undefined;
    server = await startTestServer({
      name: "settings-http",
      portBase: 43500,
      env,
      // Saved on the page by an older version.
      prepare: (home) =>
        writeFileSync(
          join(home, "app-settings.json"),
          JSON.stringify({ mail: { provider: "qq", user: "me@qq.com", authCode: CODE }, trackPollMinutes: 15 }),
        ),
    });
    base = server.base;
  }, 90_000);

  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  it("deletes a mailbox and authorization code saved on the page by an older version", async () => {
    const file = readFileSync(join(server!.home, "app-settings.json"), "utf8");
    expect(file).not.toContain(CODE);
    expect(file).not.toContain("me@qq.com");
    expect(JSON.parse(file).trackPollMinutes).toBe(15);
    expect(server!.output()).toContain("[设置] 已删除以前在设置页保存的邮箱和授权码");
    expect(server!.output()).not.toContain(CODE);
  });

  it("settings: mail is read-only and empty; no presets, nothing secret; wizard asked for", async () => {
    const r = await call("GET", "/api/settings");
    expect(r.status).toBe(200);
    expect(r.json.setup).toEqual({ done: false, needed: true });
    expect(r.json.mail).toEqual({ configured: false, source: null, userMasked: null, auto: true });
    expect(r.json).not.toHaveProperty("mailPresets");
    expect(r.text).not.toContain(CODE);
    expect(r.json.track.pollMinutes).toBe(15);
  });

  it("v2.27.0 page mail routes check the form, never echo the code, and save nothing on errors", async () => {
    const view = await call("GET", "/api/settings/mail");
    expect(view.status).toBe(200);
    expect(view.json.mailbox).toBeNull();
    expect((await call("PUT", "/api/settings/mail", { provider: "qq", user: "not-an-email", authCode: CODE })).status).toBe(400);
    const noCode = await call("POST", "/api/settings/mail/test", { provider: "qq", user: "x@qq.com" });
    expect(noCode.status).toBe(400);
    expect(noCode.text).not.toContain(CODE);
    expect((await call("DELETE", "/api/settings/mail")).status).toBe(404);
    expect(readFileSync(join(server!.home, "app-settings.json"), "utf8")).not.toContain(CODE);
  });

  it("数据接入: a script pushes a mail; it is stored once, processed, and shows up", async () => {
    const mail = {
      subject: "您的订单已发货",
      text: "亚马逊订单 250-1234567-7654321 已发货\n承运商：顺丰速运\n运单号：SF1234567890123",
      externalId: "<push-test-1@example.com>",
    };
    // No Origin / Sec-Fetch-Site: a script on this computer, not a page.
    const first = await call("POST", "/api/source-records", mail);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ ok: true, received: 1, inserted: 1, duplicates: 0, processed: 1 });
    const again = await call("POST", "/api/source-records", { items: [mail] });
    expect(again.json).toMatchObject({ ok: true, inserted: 0, duplicates: 1 });

    const sources = await call("GET", "/api/mail/sources?limit=10");
    expect(sources.json.sources).toHaveLength(1);
    expect(sources.json.sources[0].processStatus).not.toBe("pending");

    // Recognised into an order (or a 核实 item when unsure): it is somewhere.
    const orders = await call("GET", "/api/orders");
    const review = await call("GET", "/api/review-items");
    expect(orders.text + review.text).toContain("SF1234567890123");
  });

  it("数据接入: direct order + package, by order number", async () => {
    const created = await call("POST", "/api/orders", {
      platform: "淘宝",
      orderNo: "TB-PUSH-1",
      currency: "CNY",
      amount: 88,
      items: [{ name: "测试商品" }],
    });
    expect(created.status).toBe(201);
    const pkg = await call("POST", `/api/orders/${encodeURIComponent("TB-PUSH-1")}/packages`, {
      carrier: "中通",
      trackingNo: "ZT7788990011",
    });
    expect(pkg.status).toBe(201);
    expect(pkg.json.order.orderNo).toBe("TB-PUSH-1");
  });

  it("the order list is never stale: a write shows up on the next read (v1.9.1 read cache)", async () => {
    const list = async () => (await call("GET", "/api/orders", undefined, { "Accept-Encoding": "gzip" })).json.orders as { orderNo: string; remark?: string | null; id: string }[];
    const before = await list();
    expect((await list()).length).toBe(before.length);
    const created = await call("POST", "/api/orders", { platform: "Acme", orderNo: "ACME-CACHE-1", items: [{ name: "Acme 测试" }] });
    expect(created.status).toBe(201);
    const after = await list();
    expect(after.length).toBe(before.length + 1);
    const row = after.find((o) => o.orderNo === "ACME-CACHE-1")!;
    // an update through a different route also shows up
    const remark = await call("POST", `/api/orders/${row.id}/remark`, { remark: "缓存测试备注" });
    expect(remark.status).toBeLessThan(300);
    expect((await list()).find((o) => o.id === row.id)?.remark).toBe("缓存测试备注");
    // the page's slim view (v1.9.2) sees the same change, without the columns it never uses
    const board = (await call("GET", "/api/orders?view=board", undefined, { "Accept-Encoding": "gzip" })).json.orders as Record<string, any>[];
    const slim = board.find((o) => o.id === row.id)!;
    expect(slim.remark).toBe("缓存测试备注");
    expect(slim).not.toHaveProperty("anomalyFlags");
    expect(slim.items[0]).toEqual({ id: expect.any(String), name: "Acme 测试", quantity: 1 });
    expect(board.length).toBe(after.length);
    // 20 concurrent reads all answer, with the same content
    const many = await Promise.all(Array.from({ length: 20 }, () => list()));
    expect(new Set(many.map((m) => m.length))).toEqual(new Set([after.length]));
  });

  it("数据接入: bad input is refused; another website cannot push", async () => {
    expect((await call("POST", "/api/source-records", { text: "x" })).status).toBe(400);
    const res = await fetch(`${base}/api/source-records`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ text: "订单 123456789 运单 SF1234567890999" }),
    });
    expect(res.status).toBe(403);
    const form = await fetch(`${base}/api/source-records`, { method: "POST", body: "text=hello" });
    expect(form.status).toBe(415);
  });

  it("sets the automatic 查件 interval", async () => {
    expect((await call("PUT", "/api/settings/track", { pollMinutes: 7 })).status).toBe(400);
    expect((await call("PUT", "/api/settings/track", { pollMinutes: "30" })).status).toBe(400);
    const on = await call("PUT", "/api/settings/track", { pollMinutes: 30 });
    expect(on.json.track).toMatchObject({ pollMinutes: 30, source: "settings" });
    const off = await call("PUT", "/api/settings/track", { pollMinutes: 0 });
    expect(off.json.track.pollMinutes).toBe(0);
  });

  it("v2.38.0 switches mail between automatic and manual", async () => {
    expect((await call("GET", "/api/settings")).json.mail.auto).toBe(true);
    expect((await call("PUT", "/api/settings/mail-auto", { auto: "no" })).status).toBe(400);
    const manual = await call("PUT", "/api/settings/mail-auto", { auto: false });
    expect(manual.status).toBe(200);
    expect(manual.json.mail.auto).toBe(false);
    expect((await call("GET", "/api/settings")).json.mail.auto).toBe(false);
    const auto = await call("PUT", "/api/settings/mail-auto", { auto: true });
    expect(auto.json.mail.auto).toBe(true);
  });

  it("marks the wizard done", async () => {
    expect((await call("PUT", "/api/settings/setup", { done: "yes" })).status).toBe(400);
    const r = await call("PUT", "/api/settings/setup", { done: true });
    expect(r.json.setup).toEqual({ done: true, needed: false });
  });
});
