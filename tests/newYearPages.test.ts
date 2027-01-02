import { afterEach, describe, expect, it, vi } from "vitest";
import { dayInYear, minuteInYear } from "../src/lib/shanghaiTime.ts";
import { groupTimeline, mdTime } from "../src/lib/detailTimes.ts";
import { etaShort, lastTrackParts } from "../src/lib/homeFocus.ts";
import { inboundDayLabel, shortTime } from "../src/lib/warehousesApi.ts";
import { stamp } from "../src/lib/transitMapApi.ts";
import { mailShortTime } from "../src/lib/mailApi.ts";
import { formatDeletedAt } from "../src/lib/trashApi.ts";
import { formatSyncClock } from "../src/lib/syncHealth.ts";
import { formatRelativeEventAt } from "../src/lib/recentUpdates.ts";
import { rateLabel } from "../src/lib/fxApi.ts";
import { shortDay } from "../src/domain/consolidationPreview.ts";
import { productMeta } from "../src/lib/productReuse.ts";
import { historyTime } from "../src/lib/fxHistory.ts";
import { todayDay } from "../src/lib/addOrderDraft.ts";
import { dayZh } from "../src/lib/etaApi.ts";
import { groupChatSessions } from "../src/lib/aiSessions.ts";
import { foldsPast } from "../src/lib/calendarItems.ts";

/** 北京时间 2027-01-15 10:00 */
const NOW = Date.parse("2027-01-15T10:00:00+08:00");
const LAST = "2026-12-27T08:40:00+08:00";
const THIS = "2027-01-03T08:40:00+08:00";

describe("不是今年的日期写上年份（#280）", () => {
  it("共用的两个写法", () => {
    expect([dayInYear("2026-12-27", NOW), dayInYear("2027-01-03", NOW), dayInYear("2028-01-03", NOW), dayInYear("", NOW)]).toEqual(["2026-12-27", "01-03", "2028-01-03", ""]);
    expect([minuteInYear(Date.parse(LAST), NOW), minuteInYear(Date.parse(THIS), NOW), minuteInYear(NaN, NOW)]).toEqual(["2026-12-27 08:40", "01-03 08:40", ""]);
  });

  it("哪年按北京时间算：美国还是 12 月 31 日，北京已经是新的一年", () => {
    const edge = Date.parse("2026-12-31T16:30:00Z");
    expect([dayInYear("2026-12-31", edge), dayInYear("2027-01-01", edge)]).toEqual(["2026-12-31", "01-01"]);
  });

  it("运单详情、主界面、库存、仓库、地图、邮件、最近删除都一样", () => {
    const pair = (f: (iso: string) => string) => [f(LAST), f(THIS)];
    expect(pair((x) => mdTime(x, NOW))).toEqual(["2026-12-27 08:40", "01-03 08:40"]);
    expect(pair((x) => lastTrackParts(x, NOW)[0])).toEqual(["最后轨迹 2026-12-27 08:40", "最后轨迹 01-03 08:40"]);
    expect(pair((x) => etaShort(x.slice(0, 10), NOW))).toEqual(["2026/12/27", "01/03"]);
    expect(pair((x) => shortTime(x, NOW))).toEqual(["2026-12-27 08:40", "01-03 08:40"]);
    expect(pair((x) => shortTime(x.slice(0, 10), NOW))).toEqual(["2026-12-27", "01-03"]);
    expect(pair((x) => inboundDayLabel(x, NOW))).toEqual(["2026-12-27", "01-03"]);
    expect(pair((x) => stamp(x, NOW))).toEqual(["2026-12-27 08:40", "01-03 08:40"]);
    expect(pair((x) => mailShortTime(x, NOW))).toEqual(["2026-12-27 08:40", "01-03 08:40"]);
    expect(pair((x) => formatDeletedAt(x, NOW))).toEqual(["2026-12-27", "01-03"]);
    expect(pair((x) => shortDay(x.slice(0, 10), NOW))).toEqual(["2026-12-27", "01-03"]);
    expect(pair((x) => formatSyncClock(x, NOW))).toEqual(["2026/12/27 08:40", "1/3 08:40"]);
    expect(pair((x) => formatRelativeEventAt(x, NOW))).toEqual(["2026/12/27 08:40", "1/3 08:40"]);
    expect(pair((x) => rateLabel({ cny: 1, rateDay: x.slice(0, 10), rateSource: "ecb" } as never, NOW))).toEqual(["2026-12-27 汇率", "01-03 汇率"]);
  });

  it("倒序时间线的日期标题", () => {
    const rows = [THIS, LAST].map((occurredAt, i) => ({ key: String(i), occurredAt, title: "到达", latest: i === 0 }));
    expect(groupTimeline(rows as never, NOW).map((d) => d.label)).toEqual(["01-03 周日", "2026-12-27 周日"]);
  });
});

describe("今天是哪天、今年是哪年，按北京时间（#280）", () => {
  const edge = Date.parse("2026-12-31T16:30:00Z"); // 北京 2027-01-01 00:30
  afterEach(() => vi.useRealTimers());

  it("手动录入默认的下单日期", () => expect(todayDay(new Date(edge))).toBe("2027-01-01"));

  it("预计送达的年份", () => {
    vi.useFakeTimers({ now: edge, toFake: ["Date"] });
    expect([dayZh("2027-01-05"), dayZh("2026-12-30")]).toEqual(["1 月 5 日", "2026 年 12 月 30 日"]);
  });

  it("以前买过的商品、汇率记录", () => {
    const p = { platform: "", forwarder: "", warehouse: "", uses: 1, lastUsedAt: "2026-12-31T16:30:00Z" };
    expect(productMeta(p as never, String, edge)).toBe("上次 01-01 使用");
    expect(productMeta({ ...p, lastUsedAt: LAST } as never, String, NOW)).toBe("上次 2026-12-27 使用");
    expect(historyTime("2026-12-31T16:10:00Z", new Date(edge))).toBe("今天 00:10");
    expect(historyTime("2026-12-31T15:10:00Z", new Date(edge))).toBe("昨天 23:10");
    expect([historyTime(LAST, new Date(NOW)), historyTime(THIS, new Date(NOW))]).toEqual(["2026/12/27", "1/3 08:40"]);
  });

  it("AI 会话的今天、昨天、本周", () => {
    const s = (id: string, at: string) => ({ id, at, title: id, messages: [{ role: "user", content: "x", at }] });
    const list = [s("a", "2026-12-31T16:10:00Z"), s("b", "2026-12-31T15:10:00Z"), s("c", "2026-12-28T02:00:00Z"), s("d", "2026-12-27T02:00:00Z")];
    expect(groupChatSessions(list as never, "", edge).map((g) => [g.label, g.items.map((x) => x.id)])).toEqual([["今天", ["a"]], ["昨天", ["b"]], ["本周", ["c"]], ["更早", ["d"]]]);
  });
});

it("日历列表只在本月收起已过去的：1 月翻回去年 12 月，整月直接列出来（#281）", () => {
  expect(["2026-12", "2027-01", "2027-02"].map((m) => foldsPast(m, "2027-01-15"))).toEqual([false, true, false]);
});
