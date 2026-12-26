/** v3.9 一封信怎么打开、正文里的网址怎么写。域名都是编的。 */
import { describe, expect, it } from "vitest";
import { boxLinks, plainLinks, senderParts } from "../../shared/domain/mailLinks.ts";
import { MAIL_PROVIDERS, webmailOf } from "../../shared/mailProviders.ts";

const mail = { boxes: ["gmail"], messageId: "demo+1@shop.example", subject: "DEMO 发货通知 & 单号" };

describe("去邮箱找", () => {
  it("Gmail 用信的编号跳到那一封；没有编号的按标题搜；标题也没有就开首页", () => {
    const url = (m: Partial<typeof mail> & { messageId?: string | null }) => boxLinks({ ...mail, ...m } as typeof mail)[0]!;
    expect(url({})).toEqual({ id: "gmail", name: "Gmail", direct: true, url: "https://mail.google.com/mail/u/0/#search/rfc822msgid:demo%2B1%40shop.example" });
    expect(url({ messageId: null })).toMatchObject({ direct: true, url: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(mail.subject)}` });
    expect(url({ messageId: null, subject: "" })).toMatchObject({ direct: false, url: "https://mail.google.com/" });
  });

  it("QQ 和别家只开首页，网址里不带标题、编号", () => {
    expect(boxLinks({ ...mail, boxes: ["qq", "163", "custom", "没有这家"] })).toEqual([
      { id: "qq", name: "QQ 邮箱", url: "https://mail.qq.com/", direct: false },
      { id: "163", name: "网易 163 邮箱", url: "https://mail.163.com/", direct: false },
    ]);
  });

  it("网页版地址都是 https，在服务商自己的域名下，不是设置授权码的页面", () => {
    // 邮箱后缀和官方说明页以外，服务商自己的域名
    const own: Record<string, string> = { gmail: "google.com", outlook: "live.com", "139": "10086.cn", exmail: "qq.com", qiye163: "163.com", aliqiye: "aliyun.com" };
    for (const p of MAIL_PROVIDERS) {
      const web = webmailOf(p);
      if (p.id === "custom") { expect(web).toBeNull(); continue; }
      const u = new URL(web!);
      expect(u.protocol, p.id).toBe("https:");
      const sites = [own[p.id], ...p.domains, p.host.split(".").slice(-2).join(".")].filter(Boolean) as string[];
      expect(sites.some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`)) || /(^|\.)sina\.com\.cn$/.test(u.hostname), `${p.id} ${u.hostname}`).toBe(true);
      expect(web, p.id).not.toMatch(/password|account\.|security|options/i);
    }
  });
});

describe("原文里的网址", () => {
  it("只写通向哪里，网址本身和后面带的参数不留", () => {
    expect(plainLinks("追跡 [https://track.example/a?token=abc]\n次へ")).toBe("追跡 （链接：track.example）\n次へ");
    expect(plainLinks("https://shop.example/x?z=1を確認")).toBe("（链接：shop.example）を確認");
    expect(plainLinks("没有网址，www.shop.example 照原样")).toBe("没有网址，www.shop.example 照原样");
  });

  it("同一家的、文字不像网址的，不标", () => {
    expect(plainLinks("Shop.example [https://www.shop.example/a?b=c]")).toBe("Shop.example （链接：www.shop.example）");
    for (const said of ["点这里", "form.pdf", "help@shop.example", "1.5 公斤"]) expect(plainLinks(`${said} [https://evil.example/x]`)).toBe(`${said} （链接：evil.example）`);
  });

  it("写着一家、通向另一家的，两个都写出来", () => {
    expect(plainLinks("https://www.shop.example/orders [https://evil.example/login]")).toBe("（链接：evil.example，和文字写的 www.shop.example 不一样）");
    expect(plainLinks("https://shop.example/a [https://shop.example/b?c=d]")).toBe("（链接：shop.example）");
    // 文字没写 http 的也算
    expect(plainLinks("www.shop.example [https://evil.example/login]")).toBe("www.shop.example （链接：evil.example，和文字写的 www.shop.example 不一样）");
    expect(plainLinks("打开shop.example/upload [https://evil.example/x]")).toBe("打开shop.example/upload （链接：evil.example，和文字写的 shop.example 不一样）");
    // 冒充的常把真网站的名字放在前面
    expect(plainLinks("shop.example [https://shop.example.evil.example/x]")).toContain("不一样");
    expect(plainLinks("https://shop.example@evil.example/a")).toBe("（链接：evil.example）");
    // 第一个字母是俄文的 а
    expect(plainLinks("https://\u0430shop.example/x")).toMatch(/^（链接：xn--/);
  });
});

it("发件人：地址和自称的名字分开", () => {
  expect(senderParts('"DEMO, Shop" <no-reply@evil.example>')).toEqual({ address: "no-reply@evil.example", name: "DEMO, Shop" });
  expect(senderParts("a@shop.example")).toEqual({ address: "a@shop.example", name: "" });
  expect(senderParts('"boss@shop.example" <x@evil.example>')!.address).toBe("x@evil.example");
  expect(senderParts(" ")).toBeNull();
});
