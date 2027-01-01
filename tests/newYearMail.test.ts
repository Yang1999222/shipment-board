/** 跨年前后的信：只写月日的、「明天」「星期五」，都按收信那天推。数据是编的。 */
import { describe, expect } from "vitest";
import { extractMail } from "../src/domain/extract.ts";
import { readArrivalDay } from "../src/domain/mailArrival.ts";
import { everywhere } from "./everywhere.ts";

describe("信里没写年份的到货日，按收信那天推", () => {
  type Mail = [body: string, site: "jp" | "de" | "uk" | "us" | undefined, at: string, day: string | undefined];
  const MAILS: Mail[] = [
    // 12 月底收到，说的是 1 月
    ["お届け予定日: 1月2日", "jp", "2026-12-30T03:00Z", "2027-01-02"],
    ["お届け予定日: 12月31日～1月2日", "jp", "2026-12-28T03:00Z", "2027-01-02"],
    ["Arriving Saturday, January 2", "us", "2026-12-30T20:00Z", "2027-01-02"],
    ["Estimated delivery: December 30 - January 4", "us", "2026-12-28T20:00Z", "2027-01-04"],
    ["Estimated delivery: 2 January", "uk", "2026-12-30T20:00Z", "2027-01-02"],
    ["Arriving by 1/15", "us", "2026-12-31T20:00Z", "2027-01-15"],
    ["Zustellung: Samstag, 2. Januar", "de", "2026-12-30T10:00Z", "2027-01-02"],
    ["Voraussichtliche Lieferung am 02.01.", "de", "2026-12-30T10:00Z", "2027-01-02"],
    ["Lieferung zwischen dem 30.12. und dem 02.01.", "de", "2026-12-28T10:00Z", "2027-01-02"],
    ["预计1月2日送达", undefined, "2026-12-30T03:00Z", "2027-01-02"],
    ["预计12月30日至1月2日送达", undefined, "2026-12-28T03:00Z", "2027-01-02"],
    // 1 月初收到，说的是 12 月底
    ["お届け予定日: 12月31日", "jp", "2027-01-01T03:00Z", "2026-12-31"],
    ["预计12月20日送达", undefined, "2027-01-02T03:00Z", undefined],
    ["Your package was shipped December 30. Estimated delivery: January 4", "us", "2027-01-02T20:00Z", "2027-01-04"],
    // 明天、星期几
    ["明日お届け予定", "jp", "2026-12-31T03:00Z", "2027-01-01"],
    ["明日お届け予定", "jp", "2026-12-31T15:30Z", "2027-01-02"],
    // 上一行是下单日期，「お届け予定日」说的是下一个日期
    ["注文日：12月29日\nお届け予定日：1月4日", "jp", "2026-12-31T03:00Z", "2027-01-04"],
    ["注文日：2026/12/29\n配達予定: 1月4日", "jp", "2026-12-31T03:00Z", "2027-01-04"],
    ["下单时间：12月30日\n送达日：1月4日", undefined, "2026-12-31T03:00Z", "2027-01-04"],
    ["1月4日にお届け予定です", "jp", "2026-12-31T03:00Z", "2027-01-04"],
    ["金曜日にお届け予定", "jp", "2026-12-30T03:00Z", "2027-01-01"],
    ["Arriving tomorrow", "us", "2027-01-01T05:00Z", "2027-01-01"],
    ["Arriving Friday", "us", "2026-12-31T20:00Z", "2027-01-01"],
    ["Lieferung morgen", "de", "2026-12-31T19:00Z", "2027-01-01"],
    ["预计明天送达", undefined, "2026-12-31T03:00Z", "2027-01-01"],
    ["预计后天送达", undefined, "2026-12-31T16:30Z", "2027-01-03"],
    ["预计周六送达", undefined, "2026-12-31T03:00Z", "2027-01-02"],
    ["预计下周一送达", undefined, "2026-12-31T03:00Z", "2027-01-04"],
  ];
  everywhere("亚马逊和中文的信", () => {
    for (const [body, site, at, day] of MAILS) expect(readArrivalDay({ body, site, receivedAt: new Date(at) }), `${body} ${at}`).toBe(day);
  });

  // 不是亚马逊的信（DHL、ヤマト）没有站点：德文、日文写的「明天」是那边的明天
  everywhere("德国、日本快递的信，「明天」是那边的明天", () => {
    const day = (body: string, at: string) => readArrivalDay({ body, receivedAt: new Date(at) });
    // 柏林 12-31 20:00，北京已经是 1-1
    expect(day("Ihr Paket kommt morgen", "2026-12-31T19:00Z")).toBe("2027-01-01");
    expect(day("Ihr Paket kommt übermorgen", "2026-12-31T19:00Z")).toBe("2027-01-02");
    expect(day("Ihr Paket kommt heute", "2026-12-31T17:00Z")).toBe("2026-12-31");
    expect(day("Ihr Paket kommt am Freitag", "2026-12-31T19:00Z")).toBe("2027-01-01");
    // 东京 1-1 00:30，北京还是 12-31
    expect(day("明日お届け予定です", "2026-12-31T15:30Z")).toBe("2027-01-02");
    expect(day("土曜日にお届け予定です", "2026-12-31T15:30Z")).toBe("2027-01-02");
    // 中文的「明天」「明日」照北京
    expect(day("预计明日送达", "2026-12-31T15:30Z")).toBe("2027-01-01");
    expect(day("预计明天送达", "2026-12-31T19:00Z")).toBe("2027-01-02");
  });
});

describe("信里没写年份的下单日期", () => {
  everywhere("1 月收到、说的是 12 月下的单，算去年；当时收、后来补拉，结果一样", () => {
    const day = (bodyText: string, at: string, more = {}) => extractMail({ subject: "発送済み：「DEMO カップ」", from: "shipment-tracking@amazon.co.jp", bodyText: `注文番号 250-1111111-2222222\n${bodyText}\n`, receivedAt: new Date(at), ...more }).orderedAt;
    for (const text of ["注文日：12月30日", "注文日: 12/30", "下单日期：12月30日", "Order date: December 30", "Order placed on Dec 30", "Bestellt am 30. Dezember", "Bestellt am 30.12."]) {
      expect(day(text, "2027-01-02T03:00Z"), text).toBe("2026-12-30");
      expect(day(text, "2026-12-31T03:00Z"), text).toBe("2026-12-30");
    }
    expect(day("注文日：1月1日", "2027-01-02T03:00Z")).toBe("2027-01-01");
    // 粘贴的信不知道哪天收的，但下单总在粘贴以前
    expect(day("注文日：12月30日", "2027-01-03T03:00Z", { pasted: true })).toBe("2026-12-30");
    // 写了年份的照写的
    expect(day("注文日：2026/12/30", "2027-01-02T03:00Z")).toBe("2026/12/30");
    // 不知道哪天收的、写了两个不同的、不是下单的日期：不猜
    expect(extractMail({ subject: "発送済み", from: "shipment-tracking@amazon.co.jp", bodyText: "注文番号 250-1111111-2222222\n注文日：12月30日\n" }).orderedAt).toBeUndefined();
    expect(day("注文日：12月30日\n注文日：12月29日", "2027-01-02T03:00Z")).toBeUndefined();
    expect(day("お届け予定日: 1月4日", "2027-01-02T03:00Z")).toBeUndefined();
    expect(day("注文日：1/2", "2027-01-05T03:00Z")).toBeUndefined();
    // 只认「下单日期」后面那个，信里别的日子不算
    expect(day("注文日：12月30日\n発送日：12月31日\nお届け予定日: 1月4日", "2027-01-02T03:00Z")).toBe("2026-12-30");
    expect(day("注文日：確認中\n発送日：12月31日", "2027-01-02T03:00Z")).toBeUndefined();
    // 上次下的单、「星期五下的单」不算；下单不会在收信以后
    expect(day("前回の注文日：12月30日", "2027-01-02T03:00Z")).toBeUndefined();
    expect(day("Last order date: December 30", "2027-01-02T03:00Z")).toBeUndefined();
    expect(day("Bestellt am Freitag", "2027-01-04T03:00Z")).toBeUndefined();
    expect(day("注文日：1月3日", "2026-12-31T03:00Z")).toBeUndefined();
    // 满篇都是日期的（长长的活动信、记录）不去猜
    expect(day(`注文日：12月30日\n${"更新 2026/11/05\n".repeat(500)}`, "2027-01-02T03:00Z")).toBeUndefined();
  });
});
