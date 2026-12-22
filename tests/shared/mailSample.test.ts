/** v3 复制脱敏样本：全部是编造的邮件。换掉的要一个不漏，识别结果要和原邮件一样。 */
import { describe, expect, it } from "vitest";
import { buildMailSample } from "../../shared/domain/mailSample.ts";
import { extractMail } from "../../src/domain/extract.ts";

type Mail = { subject: string; sender: string; linkHosts?: string; text: string };

const DE: Mail = {
  subject: "Versendet: „Beispiel Kopfhörer“",
  sender: "Amazon.de <versandbestaetigung@amazon.de>",
  linkHosts: "www.amazon.de",
  text: `Hallo Mina Beispiel,

Ihr Paket ist unterwegs.
Bestellung #304-7654321-9876543
Sendungsnummer: JJD000390007654321098

Lieferadresse:
Mina Beispiel
c/o Muster GmbH
Beispielstraße 12a
10115 Berlin
Deutschland

Summe: EUR 48,99
Zahlung: Visa endend auf 4242
https://www.amazon.de/gp/css/order-details?orderID=304-7654321-9876543&ref=abc
Zustellung: Donnerstag, 2026-12-24`,
};

const JP: Mail = {
  subject: "Amazon.co.jp: 「見本 キーボード」を発送しました",
  sender: '"Amazon.co.jp" <shipment-tracking@amazon.co.jp>',
  text: `見本 花子 様

ご注文番号： 503-1112223-4445556
配送業者：ヤマト運輸
お問い合わせ伝票番号：4988-7766-5544

お届け先:
見本 花子
〒550-0001 大阪府大阪市西区見本町1丁目2-3 見本荘 405号室
電話: 090-1234-5678

合計 ￥ 12,800
お届け予定日 2026-12-25`,
};

const UK: Mail = {
  subject: "Your Amazon.co.uk order has been dispatched",
  sender: "Amazon.co.uk <ship-confirm@amazon.co.uk>",
  text: `Hello Robin,

Order #204-5556667-7778889
Delivery address
Robin Sample
14 Example Road
London
SW1A 1AA

Royal Mail tracking AB000012349GB
Order total: £23.40
Questions? Write to robin.sample@gmail.com or call +44 7700 900123.
Robin, thank you for shopping with us.`,
};

const run = (m: Mail, known = {}) => buildMailSample({ subject: m.subject, sender: m.sender, linkHosts: m.linkHosts, text: m.text }, known);
/** 用脱敏后的正文再识别一遍（正文前面有标题、发件人几行）。 */
const parse = (sample: string, m: Mail) =>
  extractMail({ subject: m.subject, from: m.sender, linkHosts: m.linkHosts, bodyText: sample.slice(sample.indexOf("\n\n") + 2) });

describe("邮件脱敏样本", () => {
  it.each([
    ["德亚", DE, ["Mina", "Beispielstraße", "10115", "Muster GmbH", "7654321", "9876543", "0003900", "4242", "orderID"]],
    ["日亚", JP, ["花子", "550-0001", "見本町", "405号室", "1112223", "4445556", "7766", "090-1234"]],
    ["英亚", UK, ["Robin", "Example Road", "SW1A", "5556667", "7778889", "000012349", "gmail.com", "7700"]],
  ] as [string, Mail, string[]][])("%s：个人内容都换掉，格式和金额日期留着", (_n, m, secrets) => {
    const { text } = run(m);
    for (const s of secrets) expect(text, s).not.toContain(s);
    expect(text).toContain("DEMO USER");
    expect(text).toContain("［演示地址］");
    expect(text).toMatch(/48,99|12,800|23\.40/);
  });

  it("换完以后看板的识别结果不变：站点、币种、金额、状态、有没有订单号", () => {
    for (const m of [DE, JP, UK]) {
      const a = extractMail({ subject: m.subject, from: m.sender, linkHosts: m.linkHosts, bodyText: m.text });
      const b = parse(run(m).text, m);
      expect({ ...b, orderNo: Boolean(b.orderNo), trackingNo: Boolean(b.trackingNo) }).toEqual({
        ...a,
        orderNo: Boolean(a.orderNo),
        trackingNo: Boolean(a.trackingNo),
      });
      expect(b.orderNo).toMatch(new RegExp(`^${a.orderNo!.slice(0, 3)}-1234567-\\d{7}$`));
    }
  });

  it("同一个号换成同一个；日期、发件系统地址不动；数出换了几处", () => {
    const { text, counts } = run(DE);
    expect(new Set(text.match(/304-1234567-\d{7}/g))).toHaveProperty("size", 1);
    expect(text).toContain("2026-12-24");
    expect(text).toContain("versandbestaetigung@amazon.de");
    expect(text).toContain("https://www.amazon.de/…");
    expect(counts).toMatchObject({ order: 1, link: 1, address: 1, number: 1 });
  });

  it("看板里记着的收件人、电话、地址，和用户补的词都换掉；短名字不误伤别的词", () => {
    const { text, counts } = buildMailSample(
      { subject: "入库通知", sender: "Wu Kong <someone@qq.com>", text: "会员 WU KONG 的包裹已到 演示仓 A-12 栋，电话 0312345678。Wukong 牌水杯。暗号 芝麻，账号 demoer2024" },
      { names: ["Wu Kong"], addresses: ["演示仓 A-12 栋"], phones: ["0312345678"], extra: ["芝麻", "demoer"] },
    );
    expect(text).not.toMatch(/WU KONG|A-12|0312345678|芝麻|someone|demoer/);
    expect(text).toContain("Wukong 牌水杯");
    expect(counts).toMatchObject({ custom: 2, address: 1 });
  });

  it("正文存的是 HTML、称呼在句子中间、名字后面紧跟中文，也换得掉", () => {
    const { text } = buildMailSample({
      subject: "发货通知",
      text:
        '<p>Dear Mina Beispiel,</p><td>Ship to</td><td>Mina Beispiel</td><td>14 Example Road</td><td>Sample Town</td><p></p><p>Total: $9.90</p>' +
        "\n尊敬的MINA BEISPIEL用户，您好\n您好，样 例名：\n尊敬的样女士，请核对邮寄地址：\n样例省样例市样例区一号\n样例大厦 801\n\n有问题请联系例女士，谢谢",
    });
    expect(text).not.toMatch(/mina|beispiel|Example Road|Sample Town|例名|样女士|例女士|样例省|801/i);
    expect(text).toContain("Total: $9.90");
    expect(text).toContain("某女士");
    expect(text).toContain("谢谢");
  });

  it("普通句子不当成地址标签或称呼", () => {
    const body = "Delivered to your front door.\nHello there,\nお客様へのお知らせ\n数量: 2";
    const { text } = buildMailSample({ subject: "Test", text: body });
    expect(text).toContain(body);
  });
});
