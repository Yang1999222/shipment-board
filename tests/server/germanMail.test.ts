/** 德国亚马逊的德文信收进来：建单、记单号、分包裹、取消，和不该进来的。信全是编的，见 tests/helpers/germanMails.ts。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItemAllocations, orderItems, orders, packages, reviewItems, sourceRecords } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { CUP, LAMP, NEW, OLD, ORDER_A, ORDER_B } from "../helpers/germanMails.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(() => client.exec("TRUNCATE orders, packages, source_records, audit_logs, review_items CASCADE"));

const [T1, T2] = ["00340000000000000017", "H9600000000000000002"] as const;
async function mail(subject: string, rawText: string, sender = "versandbestaetigung@amazon.de", at = Date.UTC(2026, 11, 28)) {
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `g${++n}`, receivedAt: new Date(at + n * 60_000), subject, sender, rawText });
  if (!r.inserted) throw new Error("没存进去");
  const done = await processSourceRecord(db, r.record.id);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return (await db.select().from(sourceRecords).where(eq(sourceRecords.id, r.record.id)))[0]!;
}
const list = async () => (await db.select().from(orders)).map((o) => [o.orderNo, o.platform, o.status, o.amount == null ? null : Number(o.amount), o.currency]);
const goods = async () => (await db.select().from(orderItems)).map((i) => `${i.name} ×${i.quantity}`).sort();
const boxes = async () => (await db.select().from(packages)).map((p) => `${p.carrier} ${p.trackingNo}`).sort();
const packed = async () => (await db.select({ name: orderItems.name, no: packages.trackingNo }).from(orderItemAllocations).innerJoin(orderItems, eq(orderItems.id, orderItemAllocations.orderItemId)).innerJoin(packages, eq(packages.id, orderItemAllocations.packageId))).map((r) => `${r.no} ${r.name}`).sort();

const TOTAL = "Zwischensumme: 1.224,90 €\nGesamtbetrag der Bestellung: 1.224,90 €";
const confirm = () => mail(`Bestellt: „${CUP}“ und 1 weiterer Artikel`, NEW({ lead: "vielen Dank für Ihre Bestellung.", when: "Zustellung zwischen 2. und 5. Januar", lines: [[CUP, 1, "24,90 €"], [LAMP, 1, "1.200,00 €"]], total: TOTAL }));
const sent = (name: string, price: string, no: string, by: string, subject = "Versandt") => mail(`${subject}: „${name}“`, NEW({ lead: "Ihr Paket ist unterwegs.", when: "Zustellung: Samstag, 2. Januar", lines: [[name, 1, price]], parcel: `Versand durch ${by}\nSendungsnummer: ${no}`, box: no === T1 ? "DEMOa1B2c" : "DEMOd3E4f" }));

describe("一单从头到尾", () => {
  it("下单确认建单：商品、件数、实付、到货日；没有包裹", async () => {
    await confirm();
    expect(await list()).toEqual([[ORDER_A, "Amazon.de", "待发货", 1224.9, "EUR"]]);
    expect(await goods()).toEqual([`${CUP} ×1`, `${LAMP} ×1`].sort());
    expect(await boxes()).toEqual([]);
    expect(String((await db.select().from(orders))[0]!.expectedDeliveryDate)).toContain("2027-01-05");
  });
  it("拆两个包裹发：各记各的快递和单号，商品各在各的包裹里；签收信再来不多出包裹", async () => {
    await confirm();
    await sent(CUP, "24,90 €", T1, "DHL");
    // 台灯还没发，不算在第一个包裹里
    expect(await packed()).toEqual([`${T1} ${CUP}`]);
    await sent(LAMP, "1.200,00 €", T2, "Hermes");
    await sent(CUP, "24,90 €", T1, "DHL", "Zugestellt");
    expect(await boxes()).toEqual([`DHL ${T1}`, `Hermes ${T2}`]);
    expect(await packed()).toEqual([`${T1} ${CUP}`, `${T2} ${LAMP}`].sort());
    expect(await goods()).toEqual([`${CUP} ×1`, `${LAMP} ×1`].sort());
    expect(await list()).toHaveLength(1);
  });
  it("2020 年登过的那种发货信：没有确认信也建单，记上单号", async () => {
    await mail(`Ihre Amazon.de-Bestellung ${ORDER_B} (24,90 €) wurde versandt`, OLD({ order: ORDER_B, when: "Samstag, 2 Januar", by: "Amazon Logistics", no: "DE9600000001" }));
    expect((await list()).map((o) => o.slice(0, 3))).toEqual([[ORDER_B, "Amazon.de", "运输中"]]);
    expect(await boxes()).toEqual(["Amazon Logistics DE9600000001"]);
  });
  it("没写单号、只有「追踪包裹」链接：一个编号一个包裹，先建好等填单号；签收信只记最新动态，不多建、不算到手", async () => {
    // 太旧的信不建包裹，日子照今天往前算
    const lately = Date.now() - 24 * 3_600_000;
    const tell = (subject: string, name: string, box: string) => mail(`${subject}: „${name}“`, NEW({ lead: "Guten Tag", lines: [[name, 1, "24,90 €"]], box }), undefined, lately);
    const now = async () => [(await db.select().from(orders)).map((o) => [o.status, o.latestSummary]), (await db.select().from(packages)).map((p) => [p.trackingNo, p.stage]), await packed()];
    await confirm();
    await tell("Versandt", CUP, "DEMOa1B2c");
    expect(await now()).toEqual([[["运输中", "运输中"]], [[null, "in_transit"]], [`null ${CUP}`]]);
    await tell("Versandt", LAMP, "DEMOd3E4f");
    const both = [[[null, "in_transit"], [null, "in_transit"]], [`null ${CUP}`, `null ${LAMP}`].sort()];
    expect(await now()).toEqual([[["运输中", "运输中"]], ...both]);
    for (const subject of ["In Zustellung", "Zugestellt"]) await tell(subject, CUP, "DEMOa1B2c");
    expect(await now()).toEqual([[["运输中", "已签收"]], ...both]);
    expect(await goods()).toHaveLength(2);
  });
  it("没送成、延误、还没发：不当成签收、发货，也不多出包裹", async () => {
    await confirm();
    for (const [subject, lead] of [["Ihre Bestellung wurde noch nicht versandt", "noch nicht versandt"], ["Ihre Lieferung verspätet sich", "Ihr Paket kommt später."], ["Versuchte Zustellung: Ihr Paket", "Ihr Paket konnte nicht zugestellt werden."]] as const) {
      await mail(subject, NEW({ lead, lines: [[CUP, 1, "24,90 €"]] }));
      expect((await list()).map((o) => o[2]), subject).toEqual(["待发货"]);
      expect(await boxes(), subject).toEqual([]);
    }
    expect(await goods()).toHaveLength(2);
  });
  it("取消信：这一单改成已取消；「没取消成」的不动", async () => {
    await confirm();
    await mail("Ihre Bestellung konnte nicht storniert werden", NEW({ lead: "Ihre Bestellung ist bereits unterwegs." }));
    expect((await list()).map((o) => o[2])).toEqual(["待发货"]);
    await mail("Ihre Amazon.de-Bestellung wurde storniert", NEW({ lead: "Ihre Bestellung wurde storniert.", lines: [[CUP, 1, "24,90 €"], [LAMP, 1, "1.200,00 €"]] }));
    expect((await list()).map((o) => o[2])).toEqual(["已取消"]);
  });
});

describe("不该进来的", () => {
  it.each([
    ["Bewerten Sie Ihren Einkauf bei Amazon.de", "demo@marketplace.amazon.de"],
    [`Ihre Rechnung zur Bestellung ${ORDER_A}`, "rechnung@amazon.de"],
    ["Ihre Prime-Mitgliedschaft wird verlängert", "prime@amazon.de"],
    ["Angebote der Woche: Heute bestellt, morgen geliefert", "store-news@amazon.de"],
    ["Ihre Bestellung wurde versandt", "service@shop.example"],
  ])("%s（%s）", async (subject, sender) => {
    const amazon = sender.includes("amazon");
    const row = await mail(subject, amazon ? NEW({ lead: "Guten Tag", parcel: `Sendungsnummer: ${T1}` }) : `Bestellnummer 9600001\nSendungsnummer: ${T1}`, sender);
    expect(row.processStatus).toBe("ignored");
    expect([await list(), await boxes(), await db.select().from(reviewItems)]).toEqual([[], [], []]);
  });
});
