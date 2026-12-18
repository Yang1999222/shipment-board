/** v2.17.4：分段转 JSON 和 JSON.stringify 一字不差；大响应 gzip 放线程池，期间不重复回应。 */
import { createServer, type Server } from "node:http";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringifyInSlices } from "../../server/http/jsonSlices.ts";
import { ASYNC_GZIP_MIN_BYTES, isResponding, send } from "../../server/http/respond.ts";

describe("stringifyInSlices", () => {
  it("各种值都和 JSON.stringify 一样", async () => {
    const rows = Array.from({ length: 4501 }, (_, i) => ({
      id: `DEMO-${i}`,
      n: i % 7 === 0 ? null : i,
      at: new Date(Date.UTC(2026, 0, 1, 0, i)),
      skip: undefined,
      fn: () => 1,
      nested: { a: [1, undefined, "x\"y\n"], big: 10n.toString() },
      text: i % 3 ? "Acme 测试" : "",
    }));
    const value = {
      ok: true,
      empty: [],
      gone: undefined,
      backup: { version: 3, exportedAt: new Date(0), rows, small: [1, 2], withNull: null, holes: [undefined, 1] },
    };
    for (const slice of [1, 2, 7, 2000, 10_000]) {
      expect(await stringifyInSlices(value, slice)).toBe(JSON.stringify(value));
    }
    expect(await stringifyInSlices([1, 2, 3], 1)).toBe("[1,2,3]");
    expect(await stringifyInSlices("x")).toBe('"x"');
    expect(await stringifyInSlices(null)).toBe("null");
  });

  it("大数组中间会让出事件循环", async () => {
    let ticks = 0;
    const iv = setInterval(() => ticks++, 0);
    await stringifyInSlices({ rows: Array.from({ length: 20_000 }, (_, i) => ({ i })) }, 100);
    clearInterval(iv);
    expect(ticks).toBeGreaterThan(0);
  });
});

describe("send：大响应在线程池里 gzip", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    server = createServer((req, res) => {
      const big = { ok: true, rows: Array.from({ length: 5000 }, (_, i) => ({ id: `DEMO-${i}`, name: "Acme 商品" })) };
      if (req.url === "/twice") {
        send(res, 200, big);
        // 处理函数回应后又出错：第二次 send 不能再回
        expect(isResponding(res)).toBe(true);
        send(res, 500, { ok: false });
        return;
      }
      send(res, 200, req.url === "/small" ? { ok: true } : big);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  async function raw(path: string) {
    const { request } = await import("node:http");
    return new Promise<{ status: number; enc: string | undefined; body: Buffer }>((resolve, reject) => {
      const req = request(base + path, { headers: { "accept-encoding": "gzip" } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode || 0, enc: res.headers["content-encoding"], body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("大响应：gzip 对、内容对", async () => {
    const r = await raw("/big");
    expect(r.status).toBe(200);
    expect(r.enc).toBe("gzip");
    const json = gunzipSync(r.body).toString("utf8");
    expect(json.length).toBeGreaterThan(ASYNC_GZIP_MIN_BYTES);
    expect(JSON.parse(json).rows).toHaveLength(5000);
  });

  it("小响应照旧", async () => {
    const r = await raw("/small");
    expect(r.enc).toBeUndefined();
    expect(JSON.parse(r.body.toString("utf8"))).toEqual({ ok: true });
  });

  it("回应后再 send 不会回第二次", async () => {
    const r = await raw("/twice");
    expect(r.status).toBe(200);
    expect(JSON.parse(gunzipSync(r.body).toString("utf8")).ok).toBe(true);
  });
});
