/**
 * 德国亚马逊德文信的样本：人名、地址、订单号、单号、商品全是编的。
 *
 * OLD 照 2020 年公开登过的一封写（标题、「Zustellung:」和写单号的那一句）；
 * NEW 是推测：照中、日、英文新版信的排法，换成德文的说法。
 */
export const [ORDER_A, ORDER_B] = ["302-9600001-1000001", "302-9600002-1000002"] as const;
export const [CUP, LAMP] = ["DEMO Thermobecher 480 ml, matt", "DEMO Faltlampe warmweiß"] as const;
export const SENT_AT = "2026-12-28T09:00:00Z";

/** 页脚里这些字哪封都有，不能拿来认 */
const FOOT = `
Rückgabe und Erstattung: Sie können Artikel innerhalb von 14 Tagen zurücksenden.
Ihre Rechnung finden Sie unter „Meine Bestellungen“. Solange der Artikel noch nicht versandt wurde, können Sie die Bestellung stornieren.
Bewerten Sie Ihren Einkauf. Entdecken Sie Angebote mit Amazon Prime.
https://www.amazon.de/gp/css/order-history
`;
type Line = [name: string, quantity: number, price: string];
const list = (lines: Line[]) => lines.map(([name, n, price]) => `* ${name}\n  Menge: ${n}\n  ${price}\n`).join("\n");

export const NEW = (o: { order?: string; lead: string; when?: string; lines?: Line[]; parcel?: string; total?: string }) => `Hallo DEMO Kunde,

${o.lead}

Bestellt
Versandt
In Zustellung
Zugestellt

${o.when ?? ""}

DEMO Kunde, Musterstraße 1, 00000 Musterstadt

Bestellnummer
${o.order ?? ORDER_A}

${list(o.lines ?? [])}
${o.parcel ?? ""}
${o.total ?? ""}
${FOOT}`;

export const OLD = (o: { order?: string; when: string; by: string; no: string }) => `Guten Tag DEMO Kunde,

wir möchten Sie darüber informieren, dass wir Ihre Bestellung versandt haben.

    Zustellung:
        ${o.when}

    Verfolgen Sie Ihre(n) Artikel:
        https://www.amazon.de/progress-tracker/demo

    Die Sendung geht an:
        DEMO Kunde
        Musterstraße 1
        00000 Musterstadt
        Deutschland

Die Sendung wurde mit ${o.by} versandt. Wenn Sie diese Sendungen verfolgen möchten, benutzen Sie bitte diese Paketverfolgungsnummern: ${o.no}.

Bestellnummer ${o.order ?? ORDER_A}
${FOOT}`;
