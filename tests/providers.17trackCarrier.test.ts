/**
 * 17TRACK 带上看板写着的承运商（v3.18.7）。假的 17TRACK 照公开文档的规矩：
 * 「单号＋承运商」算一条登记，登记成一条花 1 个额度，同一个单号换一家再登记又花 1 个；被拒的不花。
 * 单号、手机尾号全是编的，不连网。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seventeenTrackCarrier } from "../scripts/providers/carrierCodes.mjs";
import { queryWithActiveProvider } from "../scripts/providers/index.mjs";
import { saveProviderCredentials, setActiveProvider } from "../scripts/providers/settings.mjs";
import { CARRIER_NAMES } from "../shared/domain/names.ts";

type Item = Record<string, unknown> & { number: string; carrier?: number };
type Row = { number: string; carrier: number; events: string[] };

/** 编的单号；fedex 那个是 12 位纯数字，看板只能猜 */
const NO = { ups: "1Z0000000000000001", fedex: "000000000111", plain: "DEMO0000000001", sf: "SF1000000000001", zto: "78000000000001" };

function fake17(opts: { guess?: number; needsPhone?: number[]; badCodes?: number[]; rows?: Row[]; echo?: boolean; late?: boolean; tail?: string } = {}) {
  const rows: Row[] = [...(opts.rows ?? [])];
  const calls: { path: string; item: Item }[] = [];
  const state = { quota: 0, rows, calls };
  const no = (number: string, code: number, message: string) => ({ accepted: [], rejected: [{ number, error: { code, message } }] });
  const answer = (path: string, item: Item): unknown => {
    if (path === "getRealTimeTrackInfo") return { errors: [{ code: -18019912, message: "Unauthorized account access to the real-time tracking interface." }] };
    const same = rows.filter((r) => r.number === item.number && (item.carrier == null || r.carrier === item.carrier));
    if (path === "register") {
      if (item.carrier && opts.badCodes?.includes(item.carrier)) return no(item.number, -18019910, `Carrier Code ${item.carrier} is incorrect.`);
      const carrier = item.carrier ?? opts.guess;
      if (!carrier) return no(item.number, -18019903, "The carrier cannot be detected.");
      if (opts.echo) return no(item.number, -18010015, `The value ${String(item.phone_number_last_4)} of the field phone_number_last_4 is invalid.`);
      if (opts.needsPhone?.includes(carrier) && !item.phone_number_last_4) return no(item.number, -18010020, "The phone_number_last_4 field is required for this tracking. Please provide phone number. Example: '8888'.");
      if (rows.some((r) => r.number === item.number && r.carrier === carrier)) return no(item.number, -18019901, "Already registered.");
      rows.push({ number: item.number, carrier, events: [] });
      state.quota += 1;
      return { accepted: [{ number: item.number, carrier }], rejected: [] };
    }
    const unseen = opts.late && !calls.some((c) => c.path === "register");
    if (!same.length || unseen) return no(item.number, -18019902, "Not registered yet. Please register first.");
    const done = same.filter((r) => r.events.length);
    if (!done.length) return no(item.number, -18019909, "No tracking info at the moment.");
    return { accepted: same.map((r) => ({ number: r.number, carrier: r.carrier, ...(opts.tail ? { phone_number_last_4: opts.tail } : {}), track_info: { tracking: { providers: [{ provider: { key: r.carrier, name: `家 ${r.carrier}` }, events: r.events.map((description) => ({ time_iso: "2026-12-02T00:00:00Z", description })) }] } } })), rejected: [] };
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).split("/").at(-1)!;
    const [item] = JSON.parse(String(init?.body)) as Item[];
    calls.push({ path, item: item! });
    return new Response(JSON.stringify({ code: 0, data: answer(path, item!) }), { status: 200 });
  }));
  return Object.assign(state, { registers: () => calls.filter((c) => c.path === "register").map((c) => c.item) });
}

let dir = "";
const ENV = ["PROVIDER_SETTINGS_PATH", "TRACK_PROVIDER", "TRACKINGMORE_PHONE_TAIL", "KDNIAO_PHONE_TAIL", "SF_PHONE_TAIL", "KUAIDI100_PHONE"];
const before = new Map<string, string | undefined>();
beforeEach(() => {
  for (const k of ENV) before.set(k, process.env[k]);
  for (const k of ENV) delete process.env[k];
  dir = mkdtempSync(join(tmpdir(), "track17-"));
  process.env.PROVIDER_SETTINGS_PATH = join(dir, "provider-settings.json");
  saveProviderCredentials("17track", { apiKey: "DEMO-KEY" });
  setActiveProvider("17track");
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  rmSync(dir, { recursive: true, force: true });
});
const ask = (no: string, carrier?: string) => queryWithActiveProvider(no, carrier);

describe("名字 → 17TRACK 代码", () => {
  it("清单里只有一家对得上的才写；同一家的几种写法一样", () => {
    const code = (name: string) => seventeenTrackCarrier(name, NO.plain).code;
    expect(Object.fromEntries(CARRIER_NAMES.map((n) => [n, code(n)]).filter(([, c]) => c))).toEqual({
      中通快递: 190455, 圆通速递: 190157, 申通快递: 190324, 京东物流: 191121, "黑猫（Yamato）": 100062, 佐川急便: 100040, 日本邮政: 10021,
      UPS: 100002, FedEx: 100003, USPS: 21051, "DPD 中国": 101032, ECMS: 190168, 中国邮政: 3011,
    });
    for (const [a, b] of [["ヤマト運輸", "黑猫"], ["ゆうパック", "Japan Post"], ["联邦快递", "FedEx Express"], ["易客满", "ecms"], ["Royal Mail", "royal mail"], ["4PX", "递四方"]] as const) {
      expect(code(a), a).toBeTypeOf("number");
      expect(code(a), `${a} = ${b}`).toBe(code(b));
    }
  });
  it("一个名字对得上好几家、或者是照单号格式猜的：不写，让 17TRACK 认", () => {
    for (const name of ["顺丰", "顺丰国际", "SF International", "DHL", "DHL Express", "极兔", "J&T Express", "韵达", "菜鸟", "DPD", "GLS", "Hermes", "中国邮政 / EMS", "UPS（USPS 派送）", "某某转运", "", undefined]) {
      expect(seventeenTrackCarrier(name, NO.plain).code, String(name)).toBeUndefined();
    }
  });
  it("光凭几位数字猜出来的承运商，不算认得准；写的和猜的不是一家，才算", () => {
    expect(seventeenTrackCarrier("FedEx", NO.fedex)).toMatchObject({ code: 100003, sure: false });
    expect(seventeenTrackCarrier("佐川", NO.fedex)).toMatchObject({ code: 100040, sure: true });
    expect(seventeenTrackCarrier("UPS", NO.ups)).toMatchObject({ code: 100002, sure: true });
  });
});

describe("登记时带上承运商", () => {
  it("没登记过的：先问有没有，再带着代码登记一次，花 1 个额度", async () => {
    const t = fake17({ guess: 999 });
    const r = await ask(NO.plain, "佐川急便");
    expect(t.calls.map((c) => c.path)).toEqual(["getRealTimeTrackInfo", "gettrackinfo", "register", "gettrackinfo"]);
    expect(t.registers()).toEqual([{ number: NO.plain, carrier: 100040 }]);
    expect(t.quota).toBe(1);
    expect(r).toMatchObject({ ok: false, errorClass: "empty" });
    expect(r.message).toContain("刚登记这单");
  });

  it.each([["还没轨迹", []], ["有轨迹", ["Departed"]]])("以前登记过、当时猜成了别家（%s）：不重新登记，不多花额度", async (_, events) => {
    const t = fake17({ rows: [{ number: NO.plain, carrier: 999, events: [...events] }] });
    const r = await ask(NO.plain, "佐川急便");
    await ask(NO.plain, "日本邮政");
    expect(t.registers()).toEqual([]);
    expect(t.calls.some((c) => /change|delete|retrack/.test(c.path))).toBe(false);
    expect(t.quota).toBe(0);
    if (events.length) expect(r).toMatchObject({ ok: true, carrier: "家 999" });
    else expect(r.message).toContain("还没取到轨迹");
  });

  it("同一个单号登记着两家：有轨迹的里面，用看板写着的那家", async () => {
    const rows = [{ number: NO.plain, carrier: 999, events: ["别家的"] }, { number: NO.plain, carrier: 100040, events: ["佐川的"] }];
    fake17({ rows });
    expect((await ask(NO.plain, "佐川急便")).events.map((e) => e.description)).toEqual(["佐川的"]);
    fake17({ rows: [rows[0]!, { ...rows[1]!, events: [] }] });
    expect((await ask(NO.plain, "佐川急便")).events.map((e) => e.description), "看板那家还空着，用有轨迹的").toEqual(["别家的"]);
  });

  it("认不准的先让 17TRACK 猜；它也认不出，才用看板上的，还是只花 1 个", async () => {
    const guessed = fake17({ guess: 100062 });
    await ask(NO.fedex, "FedEx");
    expect(guessed.registers()).toEqual([{ number: NO.fedex }]);
    const lost = fake17();
    await ask(NO.fedex, "FedEx");
    expect(lost.registers()).toEqual([{ number: NO.fedex }, { number: NO.fedex, carrier: 100003 }]);
    expect([guessed.quota, lost.quota]).toEqual([1, 1]);
  });

  it("17TRACK 说代码不对：退回让它猜", async () => {
    const t = fake17({ guess: 100040, badCodes: [100040] });
    await ask(NO.plain, "佐川急便");
    expect(t.registers().map((i) => i.carrier)).toEqual([100040, undefined]);
    expect(t.quota).toBe(1);
  });

  it("问的时候还没有、登记时说已经登记过（别处刚登记）：照样去取结果", async () => {
    const t = fake17({ late: true, rows: [{ number: NO.plain, carrier: 100040, events: ["Departed"] }] });
    expect(await ask(NO.plain, "佐川急便")).toMatchObject({ ok: true, carrier: "家 100040" });
    expect(t.quota).toBe(0);
  });

  it("没写承运商、写的认不出：和以前一样不带", async () => {
    for (const name of [undefined, "某某转运", "DHL"]) {
      const t = fake17({ guess: 100001 });
      await ask(NO.plain, name);
      expect(t.registers()).toEqual([{ number: NO.plain }]);
    }
  });
});

describe("要手机尾号的", () => {
  const TAIL = "4321";

  it.each([["顺丰速运", NO.sf], ["顺丰国际", NO.sf], ["中通快递", NO.zto]])("%s：别的供应商那一栏存过的尾号，登记时带上", async (name, no) => {
    saveProviderCredentials("trackingmore", { phoneTail: TAIL });
    const t = fake17({ guess: 100012, needsPhone: [190455] });
    await ask(no, name);
    expect(t.registers()).toHaveLength(1);
    expect(t.registers()[0]).toMatchObject({ number: no, phone_number_last_4: TAIL });
    expect(t.calls.filter((c) => c.path === "gettrackinfo").some((c) => "phone_number_last_4" in c.item)).toBe(false);
    expect(t.quota).toBe(1);
  });

  it("用不着的不带；17TRACK 说要，才补上再登记一次", async () => {
    saveProviderCredentials("kuaidi100", { phone: "00000004321" });
    const plain = fake17({ guess: 999 });
    await ask(NO.plain, "佐川急便");
    expect(plain.registers()).toEqual([{ number: NO.plain, carrier: 100040 }]);
    const asked = fake17({ guess: 190845, needsPhone: [190845] });
    await ask(NO.plain, "某某转运");
    expect(asked.registers()).toEqual([{ number: NO.plain }, { number: NO.plain, phone_number_last_4: TAIL }]);
    expect(asked.quota).toBe(1);
  });

  it("没存过：不带，说清楚去哪填；不花额度", async () => {
    const t = fake17({ needsPhone: [190455] });
    const r = await ask(NO.zto, "中通快递");
    expect(t.registers()).toEqual([{ number: NO.zto, carrier: 190455 }]);
    expect(t.quota).toBe(0);
    expect(r).toMatchObject({ ok: false, errorClass: "needs_info" });
    expect(r.message).toContain("手机号后四位");
    expect(r.message).toContain("TrackingMore");
    expect(r.message).not.toMatch(/required|field/);
  });

  it("存得不对的（不是四位数字）当没存", async () => {
    saveProviderCredentials("trackingmore", { phoneTail: "12" });
    const t = fake17({ guess: 100012 });
    await ask(NO.sf, "顺丰");
    expect(t.registers()).toEqual([{ number: NO.sf }]);
    // 别处存着对的，用对的
    saveProviderCredentials("kuaidi100", { phone: "00000004321" });
    const next = fake17({ guess: 100012 });
    await ask(NO.sf, "顺丰");
    expect(next.registers()).toEqual([{ number: NO.sf, phone_number_last_4: TAIL }]);
  });

  it("17TRACK 的结果里带着尾号：查到了轨迹，给出来的也没有它", async () => {
    saveProviderCredentials("trackingmore", { phoneTail: TAIL });
    fake17({ tail: TAIL, rows: [{ number: NO.sf, carrier: 100012, events: ["已揽收"] }] });
    const r = await ask(NO.sf, "顺丰");
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain(TAIL);
  });

  it("17TRACK 把尾号写进报错里：看板给出来的话里没有它，控制台也没有", async () => {
    saveProviderCredentials("trackingmore", { phoneTail: TAIL });
    fake17({ guess: 100012, echo: true });
    const logs = (["log", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const r = await ask(NO.sf, "顺丰");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("****");
    expect(JSON.stringify(r)).not.toContain(TAIL);
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(TAIL);
    logs.forEach((l) => l.mockRestore());
  });
});
