/** 加了德文规则以后，中文、日文、英文的信读法不变。标题、单号、商品全是编的。 */
import { describe, expect, it } from "vitest";
import { isCancelMail, isOrderConfirmation, isPlacedNow, isReturnMail } from "../../shared/domain/mailItems.ts";
import { isDeliveredMail, isParcelMail } from "../../shared/domain/mailParcels.ts";
import { germanKind } from "../../shared/domain/mailGerman.ts";
import { readMailMoney } from "../../shared/domain/money.ts";
import { classifyMail } from "../../src/domain/classify.ts";
import { extractMail } from "../../src/domain/extract.ts";

const NO = "302-9600001-1000001";
const read = (subject: string, bodyText = `Order #${NO}`) => extractMail({ subject, bodyText, from: "order-update@amazon.de", receivedAt: "2027-01-02T03:00:00Z" });

describe("英文的取消信：about、above 不是德文的 Abo（订阅）", () => {
  it.each(["About your cancelled order", "Information about your cancelled Amazon order", `Important information about your cancelled order ${NO}`, "The order above has been cancelled", "Your order has been cancelled – more about refunds soon"])("%s", (s) => {
    expect(isCancelMail(s)).toBe(true);
    const mail = read(s, `Order #${NO}\n* DEMO Becher\nQuantity: 1\nWas arriving January 5`);
    // 取消了的单没有到货日
    expect([mail.statusHint, mail.eta]).toEqual(["已取消", undefined]);
    expect(classifyMail({ subject: s, bodyText: `Order #${NO}` })).toBe("order");
  });
  it("德文的订阅取消了，单子还在", () => {
    for (const s of ["Ihr Abo wurde storniert", "Ihre Abos wurden storniert", "Ihr Spar-Abo für DEMO Becher wurde storniert", "Ihr Abonnement wurde storniert", "Stornierung Ihres Abonnements"]) expect(isCancelMail(s), s).toBe(false);
  });
});

describe("商品名里没成对的德文引号，不吃掉后面的字", () => {
  const CUT = ["DEMO „Zitat Bu...", "»DEMO Buch...", "DEMO » Kit"];
  it.each(CUT)("%s", (name) => {
    for (const s of [`Your Amazon.de order of "${name}" has been dispatched`, `Your Amazon.de order of “${name}” has shipped`, `「${name}」を発送しました`]) {
      expect([isParcelMail(s), isOrderConfirmation(s), isPlacedNow(s), read(s).statusHint], s).toEqual([true, false, false, "运输中"]);
    }
    for (const s of [`您的订单“${name}”已送达`, `「${name}」の配達完了`, `Your order of "${name}" has been delivered`]) expect([isParcelMail(s), read(s).statusHint], s).toEqual([true, "已签收"]);
    expect(isDeliveredMail(`您的订单“${name}”已送达`)).toBe(true);
    for (const s of [`Your order of "${name}" was cancelled`, `您订购的“${name}”已取消`, `Amazon.co.jpでご注文の「${name}」のキャンセル`]) expect([isCancelMail(s), read(s).statusHint], s).toEqual([true, "已取消"]);
    expect(isReturnMail(`您购买的“${name}”已退款`)).toBe(true);
  });
  it("没有引号的也一样", () => {
    expect([isParcelMail("Your Amazon.de order of DEMO Kit » Large has shipped"), isOrderConfirmation("Your Amazon.de order of DEMO Kit » Large has shipped")]).toEqual([true, false]);
  });
});

it("名字没加引号、里面有德文字的英文标题，不当成德文信", () => {
  for (const name of ["DEMO Paketwaage", "DEMO Versandtasche XL", "DEMO Rückgabe-Etiketten"]) {
    for (const s of [`Arriving today: ${name}`, `Now arriving tomorrow: ${name}`]) expect([germanKind(s), isParcelMail(s)], s).toEqual([null, true]);
    for (const s of [`Cancelled: ${name}`, `Canceled: ${name}`]) expect([germanKind(s), isCancelMail(s)], s).toEqual([null, true]);
  }
});

describe("金额后面跟着的横线不是减号", () => {
  const paid = (body: string) => [...readMailMoney({ subject: "Your Amazon.de order", body: `Order #${NO}\n${body}` }).values()].map((r) => r.paid && `${r.paid.amount} ${r.paid.currency}`);
  it.each(["Order total: 24.90 EUR - 2 items", "Total: 24.90 EUR -2 items", "Order total: 24.90 € - 2 items", "Total: 24.90 € − 5.00 € discount", "Gesamtbetrag: 24,90 EUR - 2 Artikel", "Gesamtbetrag: 24,90€ - 2 Artikel"])("%s", (line) => expect(paid(line)).toEqual(["24.9 EUR"]));
});
