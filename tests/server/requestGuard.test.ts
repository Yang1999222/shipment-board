import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  guardBrowserRequest,
  HttpError,
  hostnameOf,
  readJsonBody,
} from "../../server/requestGuard.ts";

function fakeReq(
  method: string,
  headers: Record<string, string>,
): IncomingMessage {
  return { method, headers } as unknown as IncomingMessage;
}

const LOCAL = { host: "127.0.0.1:43123" };

describe("requestGuard: host allowlist (DNS rebinding)", () => {
  afterEach(() => {
    delete process.env.API_ALLOWED_HOSTS;
  });

  it("parses hostnames with ports and IPv6", () => {
    expect(hostnameOf("LocalHost:43123")).toBe("localhost");
    expect(hostnameOf("[::1]:43125")).toBe("[::1]");
    expect(hostnameOf("127.0.0.1")).toBe("127.0.0.1");
  });

  it("allows loopback hosts and rejects a rebinding hostname", () => {
    expect(guardBrowserRequest(fakeReq("GET", LOCAL), "/api/orders").ok).toBe(
      true,
    );
    expect(
      guardBrowserRequest(fakeReq("GET", { host: "localhost:43125" }), "/api/orders").ok,
    ).toBe(true);
    const evil = guardBrowserRequest(
      fakeReq("GET", { host: "evil.example:43123" }),
      "/api/ledger/export",
    );
    expect(evil).toMatchObject({ ok: false, status: 421, code: "host_not_allowed" });
  });

  it("allows IP addresses (colleagues on the network), still refuses unknown names", () => {
    for (const host of ["192.168.1.23:43125", "10.0.0.8", "[fe80::1]:43125", "[fd00::5]"]) {
      expect(guardBrowserRequest(fakeReq("GET", { host }), "/api/orders").ok).toBe(true);
    }
    for (const host of ["999.1.1.1", "192.168.1", "board.lan", "192.168.1.23.evil.example", "[evil]"]) {
      expect(guardBrowserRequest(fakeReq("GET", { host }), "/api/orders")).toMatchObject({
        ok: false,
        status: 421,
      });
    }
  });

  it("honours API_ALLOWED_HOSTS entries and the * escape hatch", () => {
    process.env.API_ALLOWED_HOSTS = "board.lan,.example.org";
    expect(guardBrowserRequest(fakeReq("GET", { host: "board.lan" }), "/api/x").ok).toBe(true);
    expect(guardBrowserRequest(fakeReq("GET", { host: "a.example.org" }), "/api/x").ok).toBe(true);
    expect(guardBrowserRequest(fakeReq("GET", { host: "other.lan" }), "/api/x").ok).toBe(false);
    process.env.API_ALLOWED_HOSTS = "*";
    expect(guardBrowserRequest(fakeReq("GET", { host: "other.lan" }), "/api/x").ok).toBe(true);
  });

  it("does not touch non-API paths", () => {
    expect(guardBrowserRequest(fakeReq("GET", { host: "evil.example" }), "/index.html").ok).toBe(true);
  });
});

describe("requestGuard: cross-site writes (CSRF)", () => {
  it("blocks Sec-Fetch-Site cross-site / same-site writes", () => {
    for (const site of ["cross-site", "same-site"]) {
      const d = guardBrowserRequest(
        fakeReq("POST", { ...LOCAL, "sec-fetch-site": site }),
        "/api/ops/write-freeze",
      );
      expect(d).toMatchObject({ ok: false, status: 403, code: "cross_site" });
    }
  });

  it("blocks a foreign Origin even without Sec-Fetch-Site", () => {
    const d = guardBrowserRequest(
      fakeReq("POST", { ...LOCAL, origin: "https://evil.example" }),
      "/api/orders",
    );
    expect(d).toMatchObject({ ok: false, status: 403, code: "cross_origin" });
    const nullOrigin = guardBrowserRequest(
      fakeReq("POST", { ...LOCAL, origin: "null" }),
      "/api/orders",
    );
    expect(nullOrigin.ok).toBe(false);
  });

  it("requires application/json when a body is sent (no text/plain simple requests)", () => {
    const plain = guardBrowserRequest(
      fakeReq("POST", { ...LOCAL, "content-type": "text/plain", "content-length": "12" }),
      "/api/mail/sync",
    );
    expect(plain).toMatchObject({ ok: false, status: 415 });
    const json = guardBrowserRequest(
      fakeReq("POST", {
        ...LOCAL,
        origin: "http://127.0.0.1:43123",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json; charset=utf-8",
        "content-length": "12",
      }),
      "/api/mail/sync",
    );
    expect(json.ok).toBe(true);
  });

  it("allows body-less same-origin POSTs and CLI callers without Origin", () => {
    expect(guardBrowserRequest(fakeReq("POST", LOCAL), "/api/tasks/x/complete").ok).toBe(true);
    expect(
      guardBrowserRequest(
        fakeReq("POST", { ...LOCAL, "content-type": "application/json", "content-length": "2" }),
        "/api/orders",
      ).ok,
    ).toBe(true);
  });

  it("leaves the token-protected webhook to its own check", () => {
    const d = guardBrowserRequest(
      fakeReq("POST", { ...LOCAL, origin: "https://provider.example", "content-type": "text/plain", "content-length": "5" }),
      "/api/track/webhook",
    );
    expect(d.ok).toBe(true);
  });
});

describe("requestGuard: readJsonBody", () => {
  const body = (text: string) =>
    Readable.from([Buffer.from(text)]) as unknown as IncomingMessage;

  it("parses JSON and treats an empty body as {}", async () => {
    expect(await readJsonBody(body('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJsonBody(Readable.from([]) as unknown as IncomingMessage)).toEqual({});
  });

  it("rejects malformed JSON with 400", async () => {
    await expect(readJsonBody(body("{oops"))).rejects.toMatchObject({
      status: 400,
      code: "invalid_json",
    });
  });

  it("rejects bodies over the cap with 413", async () => {
    const err = await readJsonBody(body("x".repeat(64)), 16).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(413);
  });
});
