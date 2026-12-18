import { createServer, request, type Server } from "node:http";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { send } from "../../server/http/respond.ts";

const big = { rows: Array.from({ length: 200 }, (_, i) => ({ i, name: `订单 ${i}` })) };

function get(port: number, path: string, encoding?: string) {
  return new Promise<{ headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, headers: encoding ? { "Accept-Encoding": encoding } : {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("send() gzip", () => {
  let server: Server;
  let port = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      send(res, 200, req.url === "/small" ? { ok: true } : big);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("gzips large JSON when the client accepts it", async () => {
    const res = await get(port, "/big", "gzip, deflate, br");
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers.vary).toBe("Accept-Encoding");
    expect(JSON.parse(gunzipSync(res.body).toString("utf8"))).toEqual(big);
    expect(res.body.length).toBeLessThan(JSON.stringify(big).length / 3);
  });

  it("sends plain JSON without Accept-Encoding", async () => {
    const res = await get(port, "/big");
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(res.body.toString("utf8"))).toEqual(big);
  });

  it("does not gzip small bodies", async () => {
    const res = await get(port, "/small", "gzip");
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(res.body.toString("utf8"))).toEqual({ ok: true });
  });
});
