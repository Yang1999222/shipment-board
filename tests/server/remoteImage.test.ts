/** v2.14.0 从链接取图片：地址检查、跳转、商品页主图、大小和格式。 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemoryDb } from "../../server/db/client.ts";
import { checkUrl, fetchRemoteImage, findPageImage, isBlockedAddress } from "../../server/services/remoteImage.ts";
import { call } from "./googleFake.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

describe("isBlockedAddress / checkUrl", () => {
  it("blocks private, loopback, link-local and reserved addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "not-an-ip"]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });
  it("only takes http(s) on default ports without credentials", () => {
    expect(checkUrl("https://example.com/a.jpg").ok).toBe(true);
    expect(checkUrl("http://example.com:80/a.jpg").ok).toBe(true);
    expect(checkUrl("ftp://example.com/a.jpg").ok).toBe(false);
    expect(checkUrl("file:///etc/passwd").ok).toBe(false);
    expect(checkUrl("https://user:pw@example.com/a.jpg").ok).toBe(false);
    expect(checkUrl("https://example.com:8443/a.jpg").ok).toBe(false);
    expect(checkUrl("not a url").ok).toBe(false);
  });
});

describe("findPageImage", () => {
  it("reads og:image, then twitter:image, then image_src; resolves relative URLs", () => {
    expect(findPageImage(`<head><meta property="og:image" content="https://cdn.example.com/p/main.jpg?x=1&amp;y=2"></head>`, "https://shop.example.com/item/1")).toBe(
      "https://cdn.example.com/p/main.jpg?x=1&y=2",
    );
    expect(findPageImage(`<meta content='/img/a.png' name='twitter:image'>`, "https://shop.example.com/item/1")).toBe("https://shop.example.com/img/a.png");
    expect(findPageImage(`<link rel="image_src" href="b.webp">`, "https://shop.example.com/item/")).toBe("https://shop.example.com/item/b.webp");
    expect(findPageImage(`<html><body>nothing</body></html>`, "https://shop.example.com/")).toBe(null);
  });
});

describe("fetchRemoteImage", () => {
  let server: Server;
  let base = "";
  const opts = { allowAddress: (ip: string) => ip === "127.0.0.1", anyPort: true, resolve: async () => ["127.0.0.1"] };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const u = req.url || "/";
      if (u === "/a.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(PNG);
      } else if (u === "/hop") {
        res.writeHead(302, { Location: "/a.png" });
        res.end();
      } else if (u === "/loop") {
        res.writeHead(302, { Location: "/loop" });
        res.end();
      } else if (u === "/to-private") {
        res.writeHead(302, { Location: "http://10.0.0.5/a.png" });
        res.end();
      } else if (u === "/page") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<html><head><meta property="og:image" content="/a.png"></head></html>`);
      } else if (u === "/svg") {
        res.writeHead(200, { "Content-Type": "image/svg+xml" });
        res.end("<svg xmlns='http://www.w3.org/2000/svg'/>");
      } else if (u === "/big") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]));
      } else if (u === "/slow") {
        setTimeout(() => res.end(PNG), 3000);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://demo.example.com:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("gets an image, follows redirects and product pages", async () => {
    const a = await fetchRemoteImage(`${base}/a.png`, opts);
    expect(a).toMatchObject({ ok: true, mimeType: "image/png", fileName: "a.png" });
    expect(a.ok && a.bytes.equals(PNG)).toBe(true);
    expect(await fetchRemoteImage(`${base}/hop`, opts)).toMatchObject({ ok: true, url: `${base}/a.png` });
    expect(await fetchRemoteImage(`${base}/page`, opts)).toMatchObject({ ok: true, mimeType: "image/png" });
  });

  it("refuses loops, private hops, non-images, too large, slow and missing", async () => {
    expect(await fetchRemoteImage(`${base}/loop`, opts)).toMatchObject({ ok: false, message: "跳转次数太多" });
    expect(await fetchRemoteImage(`${base}/to-private`, opts)).toMatchObject({ ok: false, code: "blocked" });
    expect(await fetchRemoteImage(`${base}/svg`, opts)).toMatchObject({ ok: false, code: "not_image" });
    expect(await fetchRemoteImage(`${base}/big`, opts)).toMatchObject({ ok: false, code: "too_large" });
    expect(await fetchRemoteImage(`${base}/slow`, { ...opts, timeoutMs: 1000 })).toMatchObject({ ok: false, code: "timeout" });
    expect(await fetchRemoteImage(`${base}/nope`, opts)).toMatchObject({ ok: false, code: "unreachable" });
    // without the test allowance, loopback is blocked before connecting
    expect(await fetchRemoteImage(`${base}/a.png`, { anyPort: true, resolve: async () => ["127.0.0.1"] })).toMatchObject({ ok: false, code: "blocked" });
  });

  it("the route refuses local and odd links", async () => {
    const mem = await createMemoryDb();
    for (const url of ["http://127.0.0.1/a.png", "http://localhost/a.png", "http://169.254.169.254/latest/meta-data", "file:///etc/passwd", `${base}/a.png`]) {
      const r = await call(mem.db, "POST", "/api/images/fetch-url", { url });
      expect(r.status, url).toBe(400);
    }
    expect((await call(mem.db, "POST", "/api/images/fetch-url", {})).status).toBe(400);
    await mem.client.close();
  });
});
