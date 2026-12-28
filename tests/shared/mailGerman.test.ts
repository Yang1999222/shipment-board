/** 德国亚马逊的德文信：标题是哪一种，单号、承运商、商品名怎么读。标题和单号全是编的。 */
import { describe, expect, it } from "vitest";
import { germanItem, germanKind, germanParcel, type GermanKind } from "../../shared/domain/mailGerman.ts";
import { cancelSubject, isCancelMail, isOrderConfirmation, isPlacedNow, isReturnMail } from "../../shared/domain/mailItems.ts";
import { isParcelMail } from "../../shared/domain/mailParcels.ts";

const NO = "302-9600001-1000001";
const SUBJECTS: Record<Exclude<GermanKind, "cancel">, string[]> = {
  ordered: ["Bestellt: „DEMO Becher…“", "Bestellt: „DEMO Becher“ und 1 weiterer Artikel", "Ihre Bestellung bei Amazon.de", `Ihre Amazon.de-Bestellung (${NO})`, "Ihre Amazon.de Bestellung von DEMO Becher", "Ihre Amazon.de Bestellung von \"DEMO Becher...\"", "Bestellbestätigung", "Vielen Dank für Ihre Bestellung", "Vielen Dank für deine Bestellung"],
  shipped: [`Ihre Amazon.de-Bestellung ${NO} (24,90 €) wurde versandt`, "Versandt: „DEMO Becher“", "Versendet: „DEMO Becher“", "Dein Paket wurde versendet", "Ihr Paket ist unterwegs", "Versandbestätigung für Ihre Bestellung", "Ihr Paket wurde an den Versanddienstleister übergeben", "Ihr Paket ist im Zustellzentrum eingetroffen", "Ihre Sendung wurde an DHL übergeben", "WG: Versandt: „DEMO Becher“"],
  out: ["In Zustellung: „DEMO Becher“", "Ihr Paket kommt heute", "Zustellung heute: „DEMO Becher“", "Ihr Paket wird heute zugestellt"],
  delivered: ["Zugestellt: „DEMO Becher“", "Geliefert: „DEMO Becher“", "Dein Paket wurde zugestellt", "Ihr Paket wurde heute zugestellt", "Ihre Sendung wurde im Briefkasten hinterlegt", "Ihr Paket wurde bei Ihrem Nachbarn abgegeben"],
  pickup: ["Abholbereit: „DEMO Becher“", "Die Sendung wurde an Ihren Abholort geliefert und liegt zur Abholung bereit", "Ihr Paket liegt zur Abholung bereit", "Erinnerung: Ihr Paket wartet auf Abholung"],
  missed: ["Versuchte Zustellung: „DEMO Becher“", "Ihr Paket konnte nicht zugestellt werden", "Zustellung Ihres Pakets nicht möglich", "Zustellversuch: Wir haben Sie verpasst", "Ihr Paket konnte heute nicht geliefert werden", "Wir konnten Ihr Paket nicht zustellen", "Wir haben versucht, Ihr Paket zuzustellen"],
  waiting: ["Ihre Bestellung wurde noch nicht versandt", "Ihre Bestellung wird in Kürze versandt", "Ihre Bestellung wird für den Versand vorbereitet"],
  eta: ["Verspätet: „DEMO Becher“", "Dein Paket verspätet sich", "Ihre Lieferung verzögert sich", "Ihre Lieferung verspätet sich und kommt nicht heute", "Aktualisierung der Lieferung", "Neues Lieferdatum für Ihre Bestellung", "Ihr Paket kommt morgen", "Ihre Lieferung kommt früher als erwartet"],
  returned: ["Ihre Rückerstattung", `Erstattung für Ihre Bestellung ${NO}`, "Wir haben Ihre Rücksendung erhalten", "Ihre Ersatzlieferung wurde versandt", "Gutschrift zu Ihrer Bestellung", "Ihre Rücksendung wurde zugestellt", "Ihr Paket wird an uns zurückgesendet"],
  noise: ["Bewerten Sie Ihren Einkauf", "Wie war Ihre Lieferung?", "Haben Sie Ihr Paket erhalten?", `Ihre Rechnung zur Bestellung ${NO}`, "Ihre Bestellung bei Amazon.de: Rechnung", "Ihre Prime-Mitgliedschaft wird verlängert", "Ihr Prime Video-Angebot", "Rabatt auf Ihre nächste Bestellung", "Ihre Lieferung zum Black Friday: Angebote"],
  other: ["Problem mit der Zahlung für Ihre Bestellung", `Nachricht vom Verkäufer zu Ihrer Bestellung ${NO}`, "Heute bestellt, morgen geliefert", "Adresse für Ihre Bestellung geändert"],
};
const CANCELLED = ["Storniert: „DEMO Becher“", "Ihre Amazon.de-Bestellung wurde storniert", "Stornierung Ihrer Bestellung", "Ein Artikel Ihrer Bestellung wurde storniert"];
const STILL_ON = ["Ihre Stornierungsanfrage", "Ihre Bestellung konnte nicht storniert werden", "Ihre Bestellung wird storniert", "Ihre Rücksendung wurde storniert", "Ihre Prime-Mitgliedschaft wurde storniert"];

describe("标题说的是哪一种信", () => {
  it.each(Object.entries(SUBJECTS).flatMap(([kind, list]) => list.map((s) => [s, kind])))("%s → %s", (subject, kind) => {
    expect(germanKind(subject)).toBe(kind);
    expect([isOrderConfirmation(subject), isParcelMail(subject), isCancelMail(subject)]).toEqual([kind === "ordered", ["shipped", "out", "delivered", "pickup"].includes(kind), false]);
    if (kind === "ordered") expect(isPlacedNow(subject)).toBe(true);
    if (kind === "returned") expect(isReturnMail(subject)).toBe(true);
  });
  it.each(CANCELLED)("取消了：%s", (s) => expect([germanKind(s), isCancelMail(s), isParcelMail(s), isOrderConfirmation(s)]).toEqual(["cancel", true, false, false]));
  it.each(STILL_ON)("没有真的取消订单：%s", (s) => expect(isCancelMail(s)).toBe(false));

  it("商品名里的字不算：带引号的、没带引号的、带英寸号的", () => {
    for (const name of ["DEMO Retoure-Etiketten", "DEMO wird storniert Aufkleber", "DEMO Rechnungsbuch", "DEMO Prime Angebot", "DEMO 24\" nicht zugestellt Schild"]) {
      expect(germanKind(`Versandt: „${name}“`), name).toBe("shipped");
      expect(germanKind(`Bestellt: ${name}`), name).toBe("ordered");
      expect(germanKind(`Ihre Amazon.de Bestellung von „${name}“ wurde versandt!`), name).toBe("shipped");
      expect(germanKind(`Ihre Amazon.de Bestellung von ${name} wurde zugestellt`), name).toBe("delivered");
      expect(isReturnMail(`Ihre Amazon.de Bestellung von „${name}“`), name).toBe(false);
    }
  });
  it("别的语言的信，商品名带德文字的不算德文", () => {
    for (const s of [null, "", "Shipped: ‘DEMO Versandtasche’", "Your order of DEMO Paketwaage", "已发货：“DEMO Zustellung”", "発送済み：「DEMO Paket」", "您的 Paket 已签收", "DEMO newsletter"]) expect(germanKind(s), String(s)).toBeNull();
  });
});

describe("商品名", () => {
  it.each([
    ["Versandt: „DEMO Becher, 480 ml“ und 2 weitere Artikel", "DEMO Becher, 480 ml"],
    ["Versendet: DEMO Becher… und 1 weiterer Artikel", "DEMO Becher…"],
    ["Geliefert: „DEMO 24\" Monitor“", "DEMO 24\" Monitor"],
    ["Zugestellt: »DEMO Becher«", "DEMO Becher"],
    [`Versandt: Ihre Amazon.de-Bestellung ${NO}`, undefined],
    ["Bestellt: 2 Artikel", undefined],
    ["Ihr Paket ist unterwegs", undefined],
  ])("%s", (subject, name) => expect(germanItem(subject)).toBe(name));
  it("取消的是哪样；还有别的的，说的是一部分", () => {
    expect(cancelSubject("Storniert: „DEMO Becher“")).toEqual({ name: "DEMO Becher", partly: false });
    expect(cancelSubject("Storniert: „DEMO Becher“ und 1 weiterer Artikel")).toEqual({ name: "DEMO Becher", partly: true });
  });
});

describe("快递单号和承运商", () => {
  const S = "Versandt: „DEMO“";
  it.each<[string, string, string | undefined]>([
    ["Die Sendung wurde mit Amazon Logistics versandt. … benutzen Sie bitte diese Paketverfolgungsnummern: DE9600000001.", "DE9600000001", "Amazon Logistics"],
    ["Die Sendung wurde mit DHL versandt.\nSendungsnummer: 00340000000000000017", "00340000000000000017", "DHL"],
    ["Versanddienstleister: Hermes\nSendungsnummer: H9600000000000000001", "H9600000000000000001", "Hermes"],
    ["Versand durch DPD\nPaketnummer 96000000000001", "96000000000001", "DPD"],
    ["Zugestellt durch GLS. Trackingnummer: 96000000011", "96000000011", "GLS"],
    ["Sendungsnummer (UPS): 1Z9600000000000001", "1Z9600000000000001", "UPS"],
    ["Paketdienst: Deutsche Post\nSendungsnummer\n9600 0000 0001", "9600 0000 0001", "Deutsche Post"],
    // 没写哪家：专用的号才认得出，别的留空，不照位数猜
    ["Sendungsnummer: JJD 9600 0000 0000 0001", "JJD 9600 0000 0000 0001", "DHL"],
    ["Ihr Paket 1Z9600000000000001 ist unterwegs", "1Z9600000000000001", "UPS"],
    ["Sendungsnummer: 96000000000001", "96000000000001", undefined],
    ["Sendungsnummer: 960000000001", "960000000001", undefined],
    // 提到两家的不猜；「Versand durch Amazon」说的是谁打包，不是谁送
    ["Versand durch DHL oder Versand durch Hermes. Sendungsnummer: 96000000000001", "96000000000001", undefined],
    ["Verkauf und Versand durch Amazon. Sendungsnummer: 96000000000001", "96000000000001", undefined],
    // 后面跟着的日期、金额不是单号
    ["Sendungsnummer: 96000000000001 12. Januar", "96000000000001", undefined],
    ["Sendungsnummer 96000000000001 24,90 €", "96000000000001", undefined],
  ])("%s", (text, trackingNo, carrier) => expect(germanParcel(S, text)).toEqual({ trackingNo, carrier }));

  it("没有单号的什么都不给：说明文字、订单号都不是单号", () => {
    for (const text of ["Die Trackinginformationen finden Sie in Ihrem Konto.", "Sendungsnummer finden Sie hier", `Sendungsnummer: ${NO}`, "Die Sendung wurde mit DHL versandt."]) expect(germanParcel(S, text), text).toEqual({});
  });
  it("确认信、退货信、取消信里的单号不是发给买家的包裹", () => {
    for (const subject of ["Bestellt: „DEMO“", "Ihre Rücksendung ist eingegangen", "Storniert: „DEMO“", "Ihre Bestellung wird in Kürze versandt"]) expect(germanParcel(subject, "Sendungsnummer: 00340000000000000017"), subject).toEqual({});
  });
});
