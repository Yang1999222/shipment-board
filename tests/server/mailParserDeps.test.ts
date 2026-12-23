/** 邮件解析依赖：html-to-text 走的 htmlparser2 换了新版 domutils，解析结果要和以前一样。全是编造的邮件。 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";

const mail = (html: string | Buffer, charset = "utf-8", extra = "") =>
  Buffer.from(`From: demo@example.com\r\nTo: me@example.com\r\nSubject: DEMO\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=${charset}\r\nContent-Transfer-Encoding: base64\r\n${extra}\r\n${Buffer.from(html).toString("base64")}`);
const text = async (m: Buffer) => (await simpleParser(m)).text;

describe("邮件解析依赖", () => {
  it("装的是修复过的版本，两种引用方式都能加载", async () => {
    const req = createRequire(import.meta.url);
    const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { version: string }> };
    const versions = Object.entries(lock.packages).filter(([k]) => k.endsWith("node_modules/domutils")).map(([, v]) => v.version);
    expect(versions.length).toBeGreaterThan(0);
    for (const v of versions) {
      const [major, minor] = v.split(".").map(Number);
      expect(major! > 4 || (major === 4 && minor! >= 1), v).toBe(true);
    }
    expect(typeof (req("mailparser") as { simpleParser: unknown }).simpleParser).toBe("function");
  });

  it("订单样子的 HTML：表格、链接、列表、实体、没闭合的标签", async () => {
    const html = `<h1>ご注文の確認</h1><!-- c --><table><tr><td><a href="https://example.com/o?id=1&amp;x=2">デモ 保温ボトル &amp; カップ</a></td><td>￥1,234.50&nbsp;</td></tr></table><p>お届け予定日: <b>12/24</b><br>No. D01-0000000-0000000</p><ul><li>1<li>2</ul><p>&euro; &#x1F4E6; <i>x`;
    expect(await text(mail(html))).toBe("ご注文の確認\n\nデモ 保温ボトル & カップ [https://example.com/o?id=1&x=2]￥1,234.50\u00a0\n\nお届け予定日: 12/24\nNo. D01-0000000-0000000\n\n * 1\n * 2\n\n€ 📦 x");
  });

  it("中日文编码", async () => {
    // 「注文」的 Shift_JIS、「发货」的 GB18030
    expect(await text(mail(Buffer.from([0x92, 0x8d, 0x95, 0xb6]), "shift_jis"))).toBe("注文");
    expect(await text(mail(Buffer.from([0xb7, 0xa2, 0xbb, 0xf5]), "gb18030"))).toBe("发货");
  });

  it("嵌套很深的 HTML 不出错、不卡", async () => {
    const n = 300;
    expect(await text(mail(`${"<div>".repeat(n)}底${"</div>".repeat(n)}<p>after</p>`))).toBe("底\n\nafter");
    await expect(simpleParser(mail("<div>".repeat(20_000) + "x"))).resolves.toBeTruthy();
  });
});
