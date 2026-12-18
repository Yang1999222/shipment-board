/**
 * Live HTTP: malformed ids get 404 (not 500), error bodies never carry SQL,
 * and 备注 accepts only text.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers/testServer.ts";

describe("API error bodies and remark validation over HTTP", () => {
  let server: TestServer | null = null;
  let base = "";
  let orderId = "";

  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
  }

  beforeAll(async () => {
    server = await startTestServer({ name: "errleak", portBase: 43300 });
    base = server.base;
    const created = await call("POST", "/api/orders", { platform: "本地录入", notes: "错误测试" });
    if (created.status !== 201) throw new Error(`setup failed: ${created.status} ${created.text}`);
    orderId = (created.json.order as { id: string }).id;
  }, 90_000);

  afterAll(async () => {
    await server?.stop();
  }, 15_000);

  it.each([
    ["GET", "/api/orders/not-a-uuid"],
    ["PATCH", "/api/orders/not-a-uuid"],
    ["POST", "/api/orders/not-a-uuid/cancel"],
    ["POST", "/api/orders/not-a-uuid/remark"],
    ["GET", "/api/orders/not-a-uuid/allocations"],
    ["POST", "/api/packages/not-a-uuid/complete"],
    ["POST", "/api/orders/1'%20OR%20'1'='1/remark"],
  ])("%s %s → 404 without SQL in the body", async (method, path) => {
    const body = method === "GET" ? undefined : { remark: "x" };
    const res = await call(method, path, body);
    expect(res.status).toBe(404);
    expect(res.json.ok).toBe(false);
    expect(res.text).not.toMatch(/Failed query|select |params:|from "/i);
  });

  it.each([
    ["对象", { a: 1 }],
    ["数组", ["a", "b"]],
    ["数字", 12345],
    ["布尔", true],
  ])("remark 是%s → 400, nothing stored", async (_label, remark) => {
    const res = await call("POST", `/api/orders/${orderId}/remark`, { remark });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("invalid_remark");
    const order = await call("GET", `/api/orders/${orderId}`);
    expect(JSON.stringify(order.json)).not.toContain("[object Object]");
  });

  it("text and null are accepted", async () => {
    expect((await call("POST", `/api/orders/${orderId}/remark`, { remark: "正常备注" })).json).toMatchObject({
      ok: true,
      remark: "正常备注",
    });
    expect((await call("POST", `/api/orders/${orderId}/remark`, { remark: null })).json).toMatchObject({
      ok: true,
      remark: null,
    });
  });

  it("creating an order with a non-text remark → 400, no order made", async () => {
    const before = ((await call("GET", "/api/orders")).json.orders as unknown[]).length;
    const res = await call("POST", "/api/orders", { platform: "本地录入", notes: "x", remark: { a: 1 } });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("invalid_remark");
    expect(((await call("GET", "/api/orders")).json.orders as unknown[]).length).toBe(before);
  });
});
