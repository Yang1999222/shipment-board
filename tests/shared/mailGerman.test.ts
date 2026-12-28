/** 德国亚马逊的德文信：标题是哪一种，单号、承运商、商品名怎么读。标题和单号全是编的。 */
import { describe, expect, it } from "vitest";
import { germanItem, germanKind, germanParcel, type GermanKind } from "../../shared/domain/mailGerman.ts";
import { cancelSubject, isCancelMail, isOrderConfirmation, isPlacedNow, isReturnMail } from "../../shared/domain/mailItems.ts";
import { isDeliveredMail, isParcelMail } from "../../shared/domain/mailParcels.ts";
import { extractMail } from "../../src/domain/extract.ts";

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

/** 认错了会自动取消整单、当成到手的几种说法：没做成的、以后才做的、只做了一部分的、说的是别的东西的 */
describe("没做成的，不当成做完了", () => {
  /** 只有标题说得清的信，状态会改成什么 */
  const status = (subject: string, more = "") => extractMail({ subject, from: "versandbestaetigung@amazon.de", bodyText: `Bestellnummer: ${NO}\n${more}` }).statusHint;

  it.each([
    "Ihre Stornierung wurde abgelehnt", "Stornierung abgelehnt: „DEMO Becher“", "Stornierung Ihrer Bestellung fehlgeschlagen", "Stornierung Ihrer Bestellung von DEMO Becher fehlgeschlagen", "Stornierung angefragt", "Stornierung beantragt", "Stornierung in Bearbeitung",
    "Vermeiden Sie die Stornierung Ihrer Bestellung", "Zahlung erforderlich, sonst Stornierung Ihrer Bestellung", "Letzte Erinnerung vor der Stornierung Ihrer Bestellung", "Ihrer Bestellung droht die Stornierung", "Handlung erforderlich: Stornierung Ihrer Bestellung am 5. Januar", "Bestätigen Sie die Stornierung Ihrer Bestellung", "Ihre Stornierung wurde zurückgezogen", "Änderung unserer Stornierungsbedingungen",
    "Ihre Zahlung wurde storniert", "Ihre Erstattung wurde storniert", "Storniert: Ihre Rücksendung",
    "Stornierung bestätigen", "Stornierung eingeleitet", "Wir haben Ihre Stornierung erhalten", "Fragen zur Stornierung Ihrer Bestellung", "Kostenlose Stornierung bis 5. Januar möglich", "Wir mussten Ihre Bestellung nicht stornieren", "Ihr Abo musste storniert werden",
  ])("没取消：%s", (s) => expect([isCancelMail(s), status(s)]).toEqual([false, undefined]));

  it.each([
    "Ihre Bestellung wurde storniert", `Stornierung Ihrer Bestellung ${NO}`, "Stornierung Ihrer Amazon.de-Bestellung", "Stornierung Ihrer Bestellung vom 2. Januar", "Stornierungsbestätigung für Ihre Bestellung", "Bestätigung Ihrer Stornierung", "Ihre Stornierung war erfolgreich", "Ihre Stornierung wurde bestätigt", "Bestellung storniert", "Ihre Bestellung wurde vor dem Versand storniert", "Zahlung fehlgeschlagen: Ihre Bestellung wurde storniert", "Ihre Bestellung wurde storniert – keine Aktion erforderlich", "Ihre Bestellung wurde storniert – Erstattung veranlasst",
    "Erfolgreiche Stornierung Ihrer Bestellung", `Bestellstornierung ${NO}`, `Stornierung: Ihre Bestellung ${NO}`, `Ihre Stornierung für Bestellung ${NO}`, "Die Stornierung Ihrer Bestellung war erfolgreich", "Wir bestätigen die Stornierung Ihrer Bestellung", "Leider mussten wir Ihre Bestellung stornieren", "Ihre Bestellung musste leider storniert werden",
  ])("真取消了：%s", (s) => expect([isCancelMail(s), status(s)]).toEqual([true, "已取消"]));

  it.each([
    "Teilstornierung Ihrer Bestellung", "Ein Teil Ihrer Bestellung wurde storniert", "Teile Ihrer Bestellung wurden storniert", "Ihre Bestellung wurde teilweise storniert", "Ein Produkt Ihrer Bestellung wurde storniert", "Eine Position Ihrer Bestellung wurde storniert", "Storniert: 1 Artikel aus Ihrer Bestellung", "Storniert: 2 Artikel", "Storniert: ein Artikel Ihrer Bestellung",
    `Erfolgreiche Stornierung von Artikel(n) aus Ihrer Amazon.de-Bestellung ${NO}`, "Stornierung eines Artikels Ihrer Bestellung", "Stornierung von Teilen Ihrer Bestellung", "Ein Artikel Ihrer Bestellung musste storniert werden",
  ])("只取消了一部分、没说哪样，不当整单取消；正文列了的，就是那样：%s", (s) => {
    expect([isCancelMail(s), cancelSubject(s), status(s)]).toEqual([true, { partly: true }, undefined]);
    expect(status(s, "* DEMO Becher\nMenge: 1\n")).toBe("已取消");
  });

  it.each([
    "Ihr Paket ist noch nicht angekommen", "Ihr Paket ist nicht angekommen", "Ihre Sendung ist noch nicht eingetroffen", "Ihre Amazon.de Bestellung von „DEMO Becher“ ist noch nicht angekommen", "Ihr Paket wurde nicht erfolgreich zugestellt", "Keine Zustellung möglich: Ihr Paket",
    "Ihr Paket ist unterwegs – morgen geliefert", "Ihr Paket ist unterwegs und soll bis 5. Januar geliefert sein", "Ihr Paket ist in Deutschland angekommen", "Ihr Paket ist im Zielland eingetroffen", "Ihr Paket ist beim Zoll eingetroffen", "Ihr Artikel ist bei uns eingetroffen",
  ])("没送到：%s", (s) => {
    expect(isDeliveredMail(s)).toBe(false);
    expect(status(s)).not.toBe("已签收");
  });

  it.each(["Ihr Paket ist in der Packstation eingetroffen", "Ihr Paket wurde in einer Filiale hinterlegt", "Ihr Paket wurde im Paketshop abgegeben", "Ihr Paket ist an der Abholstation angekommen", "Ihr Paket wurde an den Amazon Locker geliefert"])("到了取件点，还要去取：%s", (s) => expect([germanKind(s), status(s)]).toEqual(["pickup", "待取件"]));

  it.each(["Ihr Paket ist angekommen", "Ihr Paket ist gut angekommen", "Ihr Paket wurde morgens zugestellt", "Ihr Paket ist heute bei Ihnen angekommen", "Ihr Paket wurde heute Morgen zugestellt", "Ihr Paket wurde heute erfolgreich zugestellt", "Ihr Paket wurde an der Haustür abgelegt", "Ein Teil Ihrer Bestellung wurde zugestellt"])("真到了：%s", (s) => expect([isDeliveredMail(s), status(s)]).toEqual([true, "已签收"]));

  it.each(["Zugestellt: Ihre Rücksendung", `Geliefert: Ihre Rücksendung zu Bestellung ${NO}`, "Versandt: Ihre Rücksendung", "Ihre Rücksendung ist bei uns eingetroffen", "Ihr zurückgesendeter Artikel ist eingetroffen", "Versandt: Ihre Ersatzlieferung"])("退货、换货的：%s", (s) => {
    expect([germanKind(s), isReturnMail(s), isParcelMail(s), status(s)]).toEqual(["returned", true, false, undefined]);
    expect(germanParcel(s, "Sendungsnummer: 00340000000000000017")).toEqual({});
  });

  it.each(["Ihre Bestellung ist noch nicht unterwegs", "Ihr Paket ist noch nicht auf dem Weg", "Ihre Bestellung wurde leider noch nicht an DHL übergeben", "Ihre Bestellung ist bald unterwegs", "Keine Artikel Ihrer Bestellung wurden bisher versandt"])("还没发：%s", (s) => expect([germanKind(s), isParcelMail(s), status(s)]).toEqual(["waiting", false, undefined]));

  it("冒号后面写着「您的……」的，还是照前面那个词认", () => {
    expect([germanKind(`Versandt: Ihre Amazon.de-Bestellung ${NO}`), germanKind("Zugestellt: Ihr Paket"), germanKind("Bestellt: Dein DEMO Becher")]).toEqual(["shipped", "delivered", "ordered"]);
  });
});
