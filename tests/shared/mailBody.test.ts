/** 信的正文先去掉排版再截长度：有的信前面几万字都是样式，要紧的话排在后面。内容全是编的。 */
import { describe, expect, it } from "vitest";
import { readForwarderMail } from "../../shared/domain/forwarderMail.ts";
import { mailBody } from "../../shared/domain/mailBody.ts";
import { readNeedsAction } from "../../shared/domain/needsAction.ts";
import { classifyMail } from "../../src/domain/classify.ts";
import { extractMail } from "../../src/domain/extract.ts";

/** 三万多字的样式 */
const CSS = Array.from({ length: 700 }, (_, i) => `.demo-${i} > td { color: #${100000 + i}; padding: ${i}px }`).join("\n");
const page = (body: string) => `<!DOCTYPE html><html><head><style type="text/css">${CSS}</style><!-- ${CSS} --><script>var a = "${"x".repeat(9000)}";</script></head><body>${body}</body></html>`;

it("样式确实有三万字", () => expect(CSS.length).toBeGreaterThan(30_000));

describe("排版代码不占位置", () => {
  const body = page("<table><tr><td>您的包裹到了海关。</td></tr><tr><td>请尽快提交身份证等信息。</td></tr><tr><td>运单号：JD9000000911</td></tr></table>");

  it("前面三万字样式，后面一句「请提交身份证」，认得出，单号也认得出", () => {
    expect(readNeedsAction({ subject: "清关通知", body })).toMatchObject({ needs: ["docs"], ref: { label: "运单", no: "JD9000000911" } });
    expect(classifyMail({ subject: "清关通知", from: "", bodyText: body })).toBe("action_required");
    expect(extractMail({ subject: "清关通知", from: "", bodyText: body }).trackingNo).toBe("JD9000000911");
  });

  it("样式的标签没了、字还在的，也一样", () => {
    const bare = `body { margin: 0 }\n@media (max-width: 600px) { ${CSS} }\n您的包裹到了海关，请尽快提交身份证等信息。`;
    expect(readNeedsAction({ subject: "清关通知", body: bare })?.needs).toEqual(["docs"]);
  });

  it("网址再长也不占位置", () => {
    const links = Array.from({ length: 30 }, (_, i) => `栏目 [https://shop.example/${"a".repeat(400)}${i}]`).join("\n");
    expect(readNeedsAction({ subject: "清关通知", body: `${links}\n您的包裹到了海关，请尽快提交身份证等信息。` })?.needs).toEqual(["docs"]);
  });

  it("转运费、订单号、实付也读得到", () => {
    const fee = readForwarderMail({ subject: "集运账单", body: page("<p>应付费用 (RMB): 3</p><p>总转运费用: 70</p><p>付款总数: 70</p>") });
    expect(fee).toMatchObject({ amount: 70, currency: "CNY" });
    const order = extractMail({ subject: "注文の確認", from: "auto-confirm@amazon.co.jp", bodyText: page("<p>注文番号： 250-0000001-0000001</p><p>注文合計： ￥1,200</p>") });
    expect(order).toMatchObject({ merchant: "amazon_jp", orderNo: "250-0000001-0000001", amount: 1200, currency: "JPY" });
  });
});

describe("mailBody", () => {
  it("链接写成「文字 [网址]」，注释、样式、脚本都不留", () => {
    expect(mailBody('<div><!--[if mso]><p>给 Outlook 看的</p><![endif]--><a class="b" href="https://shop.example/a?b=1&amp;c=2">查看&nbsp;订单</a><br>下一行</div><style>p{}</style>')).toBe("查看 订单 [https://shop.example/a?b=1&c=2]\n下一行");
  });

  it("不是网页的一个字都不动", () => {
    for (const s of ["", "请回复 <service@shop.example>\n  详情 <https://shop.example/a>", "价格 < 100，重量 > 2", "用优惠码 {DEMO}，满 100 减 10", "a { 不是样式 } b"]) expect(mailBody(s)).toBe(s);
    expect(mailBody(null)).toBe("");
    expect(mailBody("一二三四五", 3)).toBe("一二三");
  });

  it("只有样式、没有正文的，是空的", () => expect(mailBody(`<style>${CSS}`).trim()).toBe(""));
});
