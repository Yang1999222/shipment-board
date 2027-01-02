/** 邮件里的到货日：四种语言、范围、没写年份、相对日子，和不该读的。样本都是编的。 */
import { describe, expect, it } from "vitest";
import { readArrivalDay } from "../../src/domain/mailArrival.ts";
import { extractMail } from "../../src/domain/extract.ts";
import type { AmazonSite } from "../../shared/domain/amazonSite.ts";

// 2026-12-10 是周四
const read = (body: string, site: AmazonSite = "jp", receivedAt: string | null = "2026-12-10T03:00:00Z") => readArrivalDay({ body, site, receivedAt }) ?? null;

describe("读出到货日", () => {
  it.each<[string, string, AmazonSite?]>([
    ["已配送\n正在派件\n已送达\n\n将于 12月16日 送达\n\n订单", "2026-12-16"],
    ["将于\n12 月 16 日\n送达", "2026-12-16"],
    ["将于12月16日周三送达", "2026-12-16"],
    ["将于 12月16日 - 12月19日 送达", "2026-12-19"],
    ["将于 12月16日至19日 送达", "2026-12-19"],
    ["将于 12月16-19日 送达", "2026-12-19"],
    ["您的包裹已发货 将于 12月16日 送达", "2026-12-16"],
    ["预计送达日期：2026年12月18日", "2026-12-18"],
    ["预计送达：2026-12-18", "2026-12-18"],
    ["预计 12月18日 送达", "2026-12-18"],
    ["您的包裹将于 12月20日 到达", "2026-12-20"],
    ["12月20日前送达", "2026-12-20"],
    ["明天 送达", "2026-12-11"],
    ["将于 后天 送达", "2026-12-12"],
    ["将于周六送达", "2026-12-12"],
    ["将于下周二送达", "2026-12-15"],
    ["お届け予定日：12月15日（火）", "2026-12-15"],
    ["お届け予定日: 2026/12/15", "2026-12-15"],
    ["お届け予定：１２月１５日～１２月１７日", "2026-12-17"],
    ["12月15日にお届け予定です", "2026-12-15"],
    ["12月15日 火曜日にお届けします", "2026-12-15"],
    ["本日お届け予定", "2026-12-10"],
    ["Zustellung: Dienstag, 15. Dezember", "2026-12-15", "de"],
    ["Voraussichtliche Lieferung: 15. Dez. - 18. Dez.", "2026-12-18", "de"],
    ["Lieferung 15.–18. Dezember", "2026-12-18", "de"],
    ["Zustellung am 15.12.2026", "2026-12-15", "de"],
    ["Zustellung morgen", "2026-12-11", "de"],
    ["Lieferung voraussichtlich am Samstag", "2026-12-12", "de"],
    ["Arriving Tuesday, December 15", "2026-12-15", "us"],
    ["Arriving Dec 15 - Dec 18", "2026-12-18", "us"],
    ["Arriving December 15 - 18", "2026-12-18", "us"],
    ["Arriving tomorrow by 10 PM", "2026-12-10", "us"],
    ["Arriving Saturday", "2026-12-12", "uk"],
    ["Estimated delivery: 15 December 2026", "2026-12-15", "uk"],
    ["Estimated delivery date:\nTuesday, 15 December", "2026-12-15", "uk"],
    ["Your package will be delivered between December 15 and December 18", "2026-12-18", "us"],
  ])("%s → %s", (body, day, site) => {
    expect(read(body, site)).toBe(day);
  });

  it("没写年份：12 月的信写 1 月是明年，1 月的信写 12 月 31 日是去年那天", () => {
    expect(read("将于 1月3日 送达", "jp", "2026-12-28T03:00:00Z")).toBe("2027-01-03");
    expect(read("将于 12月30日 - 1月2日 送达", "jp", "2026-12-28T03:00:00Z")).toBe("2027-01-02");
    expect(read("将于 12月31日 送达", "jp", "2027-01-01T03:00:00Z")).toBe("2026-12-31");
  });

  it("「明天」按寄信那个国家的日期算", () => {
    // 东京已经 12 月 11 日，洛杉矶还是 12 月 10 日
    expect(read("将于 明天 送达", "jp", "2026-12-10T16:00:00Z")).toBe("2026-12-12");
    expect(read("Arriving tomorrow", "us", "2026-12-10T16:00:00Z")).toBe("2026-12-11");
  });
});

describe("拿不准就空着", () => {
  it.each<[string, AmazonSite?]>([
    ["订单日期：12月12日"],
    ["将于 12月16日 扣款"],
    ["预计 12月16日 发货"],
    ["已于 12月9日 送达"],
    ["包裹已于今天送达"],
    ["12月9日 到达 示例仓库"],
    ["请在 12月30日 前退货"],
    ["将于 2月30日 送达"],
    ["将于 9月1日 送达"],
    ["将于周四送达"], // 收信就是周四：今天还是下周？
    ["第一件将于 12月15日 送达，第二件将于 12月18日 送达"],
    ["12月9日にお届けしました"],
    ["Zugestellt am 9. Dezember", "de"],
    ["Delivered December 9", "us"],
    ["Order placed: December 12", "us"],
    ["Return by January 15", "us"],
    ["Estimated delivery: 11/12", "uk"], // 11 月 12 日还是 12 月 11 日
  ])("%s", (body, site) => {
    expect(read(body, site)).toBeNull();
  });

  it("没有收信时间：写全年份的读得出，其他的不推", () => {
    expect(read("预计送达：2026-12-18", "jp", null)).toBe("2026-12-18");
    expect(read("将于 12月16日 送达", "jp", null)).toBeNull();
    expect(read("将于 明天 送达", "jp", null)).toBeNull();
  });

  it("手动粘贴的信：不知道原来哪天收的，明天、周几不推；写了几月几日的往回认 60 天", () => {
    const pasted = (body: string) => readArrivalDay({ body, receivedAt: "2026-12-23T03:00:00Z", site: "jp", pasted: true }) ?? null;
    expect(pasted("将于 明天 送达")).toBeNull();
    expect(pasted("将于 周五 送达")).toBeNull();
    expect(pasted("将于 12月19日 送达")).toBe("2026-12-19");
    expect(pasted("将于 1月4日 送达")).toBe("2027-01-04");
    expect(pasted("将于 9月1日 送达")).toBeNull();
  });

  it("改期的信只认新日期", () => {
    expect(read("原定 12月12日 送达，现在预计 12月15日 送达")).toBe("2026-12-15");
    expect(read("Previously expected: December 12. Now arriving December 15", "us")).toBe("2026-12-15");
  });
});

describe("「送达日」是栏目名，「送达日本」是送到日本", () => {
  // 2027-01-02 是周六
  const at = "2027-01-02T03:00:00Z";
  it.each([
    "1月4日送达日本仓库", "1月4日前送达日本仓", "1月4日之前送达日本", "1月4日送到日本仓库", "2027年1月4日送达日本仓库", "1月3日至1月4日送达日本仓库", "下周一送达日本仓库",
    "1月4日送达日本仓库，单号：1234567890", "1月4日送达日本仓库\n单号：1234567890",
    "1月4日送达", "预计1月4日送达日本仓库", "将于1月4日送达日本仓库",
    "1月4日お届け予定日本郵便", "1月4日お届け予定\n日本郵便",
  ])("%s → 1 月 4 日", (body) => expect(read(body, "jp", at)).toBe("2027-01-04"));

  it.each(["1月4日送达日期", "1月4日送达日：", "1月4日送达日本仓库：", "1月4日送达了日本仓库", "已于1月2日送达日本仓库"])("%s：不读", (body) => expect(read(body, "jp", at)).toBeNull());

  it("上一行是下单日期，下一行才是送达那一栏：不把下单那天当到货日", () => {
    for (const label of ["送达日", "送达日期"]) expect(read(`下单时间：1月3日\n${label}：1月4日`, "jp", at), label).toBe("2027-01-04");
    for (const label of ["送达日本仓库", "送达日本时间", "送达日本仓库时间", "送到日本"]) expect(read(`下单时间：1月3日\n${label}：1月4日`, "jp", at), label).toBeNull();
    expect(read("注文日：1月3日\nお届け予定日：1月4日", "jp", at)).toBe("2027-01-04");
    expect(read("注文日：1月3日\nお届け予定日本日", "jp", at)).toBe("2027-01-02");
  });
});

describe("德文：没送成、不送的那天不是到货日", () => {
  it.each([
    "Die Zustellung am 9. Dezember war leider nicht möglich.", "Zustellung am 9. Dezember fehlgeschlagen.", "Die Lieferung am 15. Dezember ist gescheitert.", "Ihr Paket wird nicht am 15. Dezember zugestellt.", "Die Zustellung am 15. Dezember wurde storniert.",
    "Die Zustellung am 15. Dezember verzögert sich.", "Keine Zustellung am 15. Dezember.", "Keine Lieferung zwischen dem 15. Dezember und dem 17. Dezember", "Ihre Rücksendung wird am 15. Dezember geliefert.",
  ])("%s", (body) => expect(read(body, "de")).toBeNull());
  it.each([
    "Zustellung am 9. Dezember nicht möglich. Neuer Zustellversuch: 15. Dezember", "Zustellung am 15. Dezember. Nicht zu Hause? Wählen Sie einen Ablageort.", "Zustellung: Dienstag, 15. Dezember\nNicht zufrieden? Rückgabe bis 31. Januar", "Ihr Paket wird voraussichtlich am 15. Dezember zugestellt.",
  ])("%s", (body) => expect(read(body, "de")).toBe("2026-12-15"));
});

it("extractMail 带出到货日", () => {
  const got = extractMail({
    subject: "已发货：DEMO 保温杯",
    from: "shipment-tracking@amazon.co.jp",
    bodyText: "您的包裹已发货\n已送达\n\n将于 12月16日 送达\n\n订单编号 999-0000000-0000001",
    receivedAt: "2026-12-10T03:00:00Z",
  });
  expect(got).toMatchObject({ platform: "Amazon.co.jp", eta: "2026-12-16" });
});
