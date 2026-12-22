/** 外网访问：本机代理 / 隧道转来的请求不能冒充本机，明文 http 不收，猜密码按来访地址限流。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage } from "node:http";
import { authorizeBoardRequest, checkGuess, remoteKey } from "../../server/auth.ts";
import { forwardedFor, isPrivateAddress } from "../../server/forwarded.ts";
import { resetRateLimits } from "../../server/rateLimit.ts";
import { accessPayload } from "../../server/routes/settings.ts";
import { remoteChecks } from "../../src/lib/remoteAccess.ts";

const req = (headers: Record<string, string>, remoteAddress = "127.0.0.1") => ({ headers: { host: "127.0.0.1:43125", ...headers }, socket: { remoteAddress } }) as unknown as IncomingMessage;
const ask = (headers: Record<string, string>, from?: string) => authorizeBoardRequest(req(headers, from), "/api/orders");
const PASSWORD = "demo-password-long";

beforeEach(() => {
  resetRateLimits();
  vi.stubEnv("BOARD_API_TOKEN", "");
  vi.stubEnv("API_ALLOWED_HOSTS", "");
  vi.stubEnv("API_TRUST_CONTAINER_NETWORK", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("没设访问密码", () => {
  it("在这台电脑上照常打开", () => {
    for (const host of ["127.0.0.1:43125", "localhost:43125", "[::1]:43125"]) expect(ask({ host }).ok, host).toBe(true);
  });
  it("代理或隧道转来的一律拒绝，哪怕地址看着是本机", () => {
    for (const h of [{ "x-forwarded-for": "203.0.113.9" }, { "x-forwarded-for": "127.0.0.1" }, { "cf-connecting-ip": "203.0.113.9" }, { forwarded: "for=203.0.113.9" }, { "x-forwarded-proto": "https" }, { "tailscale-user-login": "demo@example.com" }])
      expect(ask(h as Record<string, string>), JSON.stringify(h)).toMatchObject({ ok: false, code: "local_only" });
    vi.stubEnv("API_TRUST_CONTAINER_NETWORK", "1");
    expect(ask({ "x-forwarded-for": "203.0.113.9" }, "172.18.0.1").ok).toBe(false);
    expect(ask({}, "172.18.0.1").ok).toBe(true);
  });
  it("隧道不加任何头，也能从外面的地址认出来", () => {
    vi.stubEnv("API_ALLOWED_HOSTS", "board.example.com");
    for (const host of ["board.example.com", "203.0.113.5:43125"]) expect(ask({ host }).ok, host).toBe(false);
  });
});

describe("设了访问密码", () => {
  beforeEach(() => vi.stubEnv("BOARD_API_TOKEN", PASSWORD));
  const token = { "x-board-token": PASSWORD };
  it("https 转来的带对密码能用，不带要登录；外网 http 拒绝，家里和组网的 http 可以", () => {
    const from = (ip: string, proto: string) => ({ "x-forwarded-for": ip, "x-forwarded-proto": proto });
    expect(ask({ ...token, ...from("203.0.113.9", "https") }).ok).toBe(true);
    expect(ask(from("203.0.113.9", "https"))).toMatchObject({ code: "login_required" });
    expect(ask({ ...token, ...from("203.0.113.9", "http") })).toMatchObject({ status: 403, code: "https_required" });
    expect(ask({ ...token, "x-forwarded-proto": "http" })).toMatchObject({ code: "https_required" });
    for (const ip of ["192.168.1.8", "100.101.1.2"]) expect(ask({ ...token, ...from(ip, "http") }).ok, ip).toBe(true);
  });
  it("代理没说是不是 https：从外面来的拒绝，并写明怎么改；家里的和这台电脑上的照常", () => {
    for (const h of [{ "x-forwarded-for": "203.0.113.9" }, { "x-forwarded-for": "2001:db8::1" }, { host: "board.example.com", "x-real-ip": "乱写" }, { host: "board.example.com" }, { host: "203.0.113.5:43125" }] as Record<string, string>[])
      expect(ask({ ...token, ...h }), JSON.stringify(h)).toMatchObject({ code: "https_required", message: expect.stringContaining("X-Forwarded-Proto") });
    for (const h of [{}, { host: "localhost:43125" }, { host: "nas:43125" }, { host: "board.home.arpa" }, { host: "192.168.1.5:43125" }, { host: "board.example.com", "x-forwarded-for": "192.168.1.8" }, { host: "board.example.com", "x-forwarded-proto": "https" }] as Record<string, string>[])
      expect(ask({ ...token, ...h }).ok, JSON.stringify(h)).toBe(true);
    // 局域网里直接打开（不经代理）不受影响
    expect(ask({ ...token, host: "board.example.com" }, "192.168.1.8").ok).toBe(true);
  });
  it("一个人猜错不影响别人；换着假地址猜，合起来也有上限", () => {
    const via = (ip: string) => req({ "x-forwarded-for": ip });
    for (let i = 0; i < 10; i++) expect(checkGuess("login", via("203.0.113.1")).ok).toBe(true);
    expect(checkGuess("login", via("203.0.113.1")).ok).toBe(false);
    expect(checkGuess("login", via("203.0.113.2")).ok).toBe(true);
    let passed = 0;
    for (let i = 0; i < 200; i++) if (checkGuess("login", via(`198.51.100.${i}`)).ok) passed++;
    expect(passed).toBeLessThanOrEqual(60);
    // 直接在这台电脑上登录不受影响
    expect(checkGuess("login", req({})).ok).toBe(true);
  });
  it("来访地址取最后一个，自己写在前面的不算；不是本机代理时不信这些头", () => {
    expect(forwardedFor(req({ "x-forwarded-for": "1.1.1.1, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(forwardedFor(req({ "x-forwarded-for": "[2001:db8::1]:443" }))).toBe("2001:db8::1");
    expect(forwardedFor(req({ "x-forwarded-for": "乱写" }))).toBeNull();
    expect(remoteKey(req({ "x-forwarded-for": "203.0.113.9" }, "192.168.1.8"))).toBe("192.168.1.8");
    expect(["10.0.0.1", "172.20.1.1", "::1", "fd00::1", "100.64.0.1"].every(isPrivateAddress)).toBe(true);
    expect(["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1"].some(isPrivateAddress)).toBe(false);
  });
});

it("设置页的四项检查：一开始不行，配好并用 https 打开一次后全过", () => {
  const states = () => remoteChecks(accessPayload()).map((c) => c.state);
  expect(states().slice(0, 2)).toEqual(["bad", "bad"]);
  vi.stubEnv("BOARD_API_TOKEN", PASSWORD);
  vi.stubEnv("API_ALLOWED_HOSTS", "board.example.com");
  ask({ host: "board.example.com", "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https" });
  expect(states()).toEqual(["ok", "ok", "ok", "ok"]);
  expect(JSON.stringify(accessPayload())).not.toMatch(/203\.0\.113|demo-password/);
  vi.stubEnv("API_ALLOWED_HOSTS", "*");
  expect(states()[1]).toBe("bad");
});
