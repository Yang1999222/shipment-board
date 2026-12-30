/** v3.1 帮手外壳：按身份选页面、三个标签、没接入的页面、不下载老板的页面。 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickScreen } from "../src/app/pickScreen.ts";
import { HELPER_PAGES } from "../src/helper/helperPages.tsx";
import { HelperShell } from "../src/helper/HelperShell.tsx";
import { useIsHelper } from "../src/helper/role.ts";
import { boardFetch, HELPER_ONLY_EVENT, LOGIN_REQUIRED_EVENT, RECOVERY_EVENT } from "../src/lib/boardFetch.ts";
import type { SessionInfo } from "../src/lib/sessionApi.ts";

const session = (role: string | null): SessionInfo =>
  ({ loggedIn: role !== null, user: role === null ? null : { kind: "member", name: "DEMO", role } }) as unknown as SessionInfo;

describe("打开时显示哪一屏", () => {
  const on = { ok: true, authRequired: true };
  it("管理员和成员看到看板，帮手看到帮手的页面，认不出的角色也只给帮手的页面", () => {
    expect(["admin", "member", "helper", "owner"].map((r) => pickScreen(on, session(r)))).toEqual(["board", "board", "helper", "helper"]);
  });
  it("没登录先登录；恢复模式先显示恢复页；没设密码直接是看板", () => {
    expect(pickScreen(on, session(null))).toBe("login");
    expect(pickScreen({ ...on, recovery: true }, session(null))).toBe("login");
    expect(pickScreen({ ...on, recovery: true }, session("admin"))).toBe("recovery");
    expect([pickScreen({ authRequired: false }, null), pickScreen(null, null)]).toEqual(["board", "board"]);
  });
});

describe("外壳", () => {
  it("顶栏有页名、配色、退出，下面几个标签，第一个选中", () => {
    const html = renderToStaticMarkup(h(HelperShell, {}));
    expect(html).toMatch(/<h1[^>]*>今天要处理<\/h1>/);
    expect(html).toContain("配色");
    expect(html).toContain("退出");
    const tabs = [...html.matchAll(/aria-selected="(true|false)"[^>]*>([^<]+)</g)].map((m) => [m[2], m[1]]);
    expect(tabs).toEqual([["今天要处理", "true"], ["库存", "false"], ["卖出", "false"], ["我的账号", "false"]]);
  });

  it("登记了的页面显示出来，页面里知道现在是帮手；没登记的写「这个页面还在做」", () => {
    const Probe = () => h("p", null, useIsHelper() ? "帮手在用" : "老板在用");
    expect(renderToStaticMarkup(h(Probe))).toContain("老板在用");
    expect(renderToStaticMarkup(h(HelperShell, { pages: [{ id: "today", label: "今天要处理", View: Probe }] }))).toContain("帮手在用");
    expect(renderToStaticMarkup(h(HelperShell, { pages: [{ id: "today", label: "今天要处理", View: null }] }))).toContain("这个页面还在做");
    expect(HELPER_PAGES.map((p) => p.id)).toEqual(["today", "stock", "sales"]);
  });
});

/** 从一个文件出发，直接 import（不算 import type）能到的所有文件；`lazy`：用到才下载的 import() 也算。 */
function reach(entry: string, seen = new Set<string>(), lazy = false): Set<string> {
  const file = resolve(entry);
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const m of readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\b)(?:[^;"']*?\sfrom\s+)?["'](\.[^"']+)["']/gm)) {
    const next = resolve(dirname(file), m[1]!);
    if (/\.tsx?$/.test(next) && existsSync(next)) reach(next, seen, lazy);
  }
  if (lazy) for (const m of readFileSync(file, "utf8").matchAll(/\bimport\(\s*["'](\.[^"']+)["']\s*\)/g)) reach(resolve(dirname(file), m[1]!), seen, lazy);
  return seen;
}
const names = (entry: string, lazy = false) => [...reach(entry, new Set(), lazy)].map((f) => f.slice(resolve(".").length + 1).replaceAll("\\", "/"));

describe("帮手不下载老板的页面", () => {
  it("外壳直接用到的文件里没有 App、老板的页面和读数据的代码", () => {
    const files = names("src/helper/HelperShell.tsx");
    expect(files).toContain("src/components/MyAccount.tsx");
    expect(files.filter((f) => /^src\/(App\.tsx|pages\/|queries\/|app\/)/.test(f))).toEqual([]);
  });

  it("帮手能打开的几页里，没有「包裹和商品」、删除框、查整单包裹的：那几个接口帮手进不去，露出来点了就报错", () => {
    const files = names("src/helper/HelperShell.tsx", true);
    expect(files).toEqual(expect.arrayContaining(["src/pages/StockPage.tsx", "src/pages/SalesPage.tsx", "src/components/stock/StockDrawer.tsx", "src/components/stock/TodoPanel.tsx"]));
    expect(files.filter((f) => /OrderParcelsCard|DeleteShipmentsDialog|FulfillmentAsk|PackageCostsCard|RefundBox|StockDelete\.|DetailStitchBody|parcelsApi|trashApi/.test(f))).toEqual([]);
  });

  it("「收到的邮件」只有管理员能看：帮手能打开的几页里没有它，也没有它的接口", () => {
    const files = names("src/helper/HelperShell.tsx", true);
    expect(files.filter((f) => /MailInbox|MailSenders|components\/mail\/|mailInboxApi|mailActions/.test(f))).toEqual([]);
    expect(HELPER_PAGES.map((p) => p.id)).not.toContain("mail");
  });

  it("入口文件不直接带上 App 和外壳，两个都是用到才下载", () => {
    const files = names("src/main.tsx");
    expect(files).toContain("src/app/shells.ts");
    expect(files.filter((f) => /^src\/(App\.tsx|pages\/|helper\/)/.test(f))).toEqual([]);
  });
});

describe("开着看板时被改成了帮手", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function eventsFor(status: number, body: unknown) {
    const target = new EventTarget();
    const seen: string[] = [];
    for (const name of [HELPER_ONLY_EVENT, LOGIN_REQUIRED_EVENT, RECOVERY_EVENT]) target.addEventListener(name, () => seen.push(name));
    vi.stubGlobal("window", target);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
    const res = await boardFetch("/api/orders");
    const read = await res.json();
    await new Promise((r) => setTimeout(r, 0));
    return { seen, read };
  }

  it("只有 helper_forbidden 才通知换页面，响应正文还能照常读", async () => {
    const body = { ok: false, code: "helper_forbidden", message: "帮手账号不能用这个功能" };
    expect(await eventsFor(403, body)).toEqual({ seen: [HELPER_ONLY_EVENT], read: body });
    expect((await eventsFor(403, { ok: false, code: "admin_only" })).seen).toEqual([]);
    expect((await eventsFor(200, { ok: true })).seen).toEqual([]);
    // v3.9.1 开着时查出数据库坏了：换成恢复页；别的 503（停写维护）不换
    expect(await eventsFor(503, { ok: false, code: "recovery" })).toEqual({ seen: [RECOVERY_EVENT], read: { ok: false, code: "recovery" } });
    expect((await eventsFor(503, { ok: false, code: "write_frozen" })).seen).toEqual([]);
  });
});
