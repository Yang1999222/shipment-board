import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import {
  REMEMBER_MS,
  SESSION_MS,
  clearedSessionCookie,
  hasValidSession,
  isHttps,
  issueSession,
  readCookie,
  sessionCookie,
  verifySession,
} from "../../server/sessionCookie.ts";

const PASSWORD = "a-long-access-password";
const NOW = Date.UTC(2026, 11, 7, 8, 0, 0);

function req(headers: Record<string, string>, encrypted = false): IncomingMessage {
  return { headers, socket: { encrypted } } as unknown as IncomingMessage;
}

describe("登录会话 cookie", () => {
  it("a session it issued is valid until it expires", () => {
    const short = issueSession(PASSWORD, false, NOW);
    expect(short.expiresAt).toBe(NOW + SESSION_MS);
    expect(verifySession(short.value, PASSWORD, NOW)).toBe(true);
    expect(verifySession(short.value, PASSWORD, NOW + SESSION_MS - 1)).toBe(true);
    expect(verifySession(short.value, PASSWORD, NOW + SESSION_MS)).toBe(false);

    const long = issueSession(PASSWORD, true, NOW);
    expect(long.expiresAt).toBe(NOW + REMEMBER_MS);
    expect(verifySession(long.value, PASSWORD, NOW + REMEMBER_MS - 1)).toBe(true);
  });

  it("does not contain the password, and every session is different", () => {
    const a = issueSession(PASSWORD, true, NOW).value;
    const b = issueSession(PASSWORD, true, NOW).value;
    expect(a).not.toContain(PASSWORD);
    expect(a).not.toBe(b);
  });

  it("a new password logs everyone out", () => {
    const { value } = issueSession(PASSWORD, true, NOW);
    expect(verifySession(value, "another-password", NOW)).toBe(false);
    expect(verifySession(value, "", NOW)).toBe(false);
  });

  it("refuses anything changed or made up", () => {
    const { value } = issueSession(PASSWORD, false, NOW);
    const [expiry, nonce, sig] = value.split(".") as [string, string, string];
    // Pushing the expiry out breaks the signature.
    expect(verifySession(`${Number(expiry) + 1000}.${nonce}.${sig}`, PASSWORD, NOW)).toBe(false);
    expect(verifySession(`${expiry}.${nonce.replace(/^./, (c) => (c === "A" ? "B" : "A"))}.${sig}`, PASSWORD, NOW)).toBe(false);
    expect(verifySession(`${expiry}.${nonce}.${sig.replace(/^./, (c) => (c === "A" ? "B" : "A"))}`, PASSWORD, NOW)).toBe(false);
    for (const junk of ["", "x", "1.2.3", `${expiry}.${nonce}`, `${value}.extra`, PASSWORD]) {
      expect(verifySession(junk, PASSWORD, NOW)).toBe(false);
    }
    // A correctly signed session that lasts longer than any handed out here.
    const far = issueSession(PASSWORD, true, NOW + REMEMBER_MS);
    expect(verifySession(far.value, PASSWORD, NOW)).toBe(false);
  });

  it("every other spelling of the signature's last character is refused (2 unused bits)", () => {
    const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    for (let i = 0; i < 20; i++) {
      const { value } = issueSession(PASSWORD, false, NOW);
      const head = value.slice(0, -1);
      const last = value.at(-1)!;
      for (const c of B64) {
        expect(verifySession(head + c, PASSWORD, NOW)).toBe(c === last);
      }
    }
  });

  it("reads its cookie among others", () => {
    const { value } = issueSession(PASSWORD, false);
    const r = req({ cookie: `theme=dark; board_session=${value}; other=1` });
    expect(readCookie(r, "board_session")).toBe(value);
    expect(readCookie(r, "missing")).toBe("");
    expect(hasValidSession(r, PASSWORD)).toBe(true);
    expect(hasValidSession(req({ cookie: "xboard_session=" + value }), PASSWORD)).toBe(false);
    expect(hasValidSession(req({}), PASSWORD)).toBe(false);
  });

  it("cookie attributes: HttpOnly, SameSite=Strict, Path=/, Secure only over https", () => {
    const browserSession = sessionCookie("v", { secure: false });
    expect(browserSession).toBe("board_session=v; Path=/; HttpOnly; SameSite=Strict");
    expect(sessionCookie("v", { maxAgeMs: REMEMBER_MS, secure: true })).toBe(
      "board_session=v; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure",
    );
    expect(clearedSessionCookie(false)).toBe("board_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
    expect(isHttps(req({}))).toBe(false);
    expect(isHttps(req({}, true))).toBe(true);
    expect(isHttps(req({ "x-forwarded-proto": "https" }))).toBe(true);
    expect(isHttps(req({ "x-forwarded-proto": "http, https" }))).toBe(false);
  });
});
