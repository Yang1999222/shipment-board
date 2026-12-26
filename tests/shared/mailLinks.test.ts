/** v3.9 一封信怎么打开、正文里的网址怎么写。域名都是编的。 */
import { describe, expect, it } from "vitest";
import { MISMATCH_NOTE, boxLinks, hasMismatch, plainLinks, senderParts } from "../../shared/domain/mailLinks.ts";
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

  /** 收信时记下的真链接的域名 */
  const HOSTS = "evil.example shop.example www.shop.example shop.example.evil.example";

  it("同一家的、文字不像网址的，不标", () => {
    expect(plainLinks("Shop.example [https://www.shop.example/a?b=c]", HOSTS)).toBe("Shop.example （链接：www.shop.example）");
    for (const said of ["点这里", "form.pdf", "help@shop.example", "1.5 公斤"]) expect(plainLinks(`${said} [https://evil.example/x]`, HOSTS)).toBe(`${said} （链接：evil.example）`);
  });

  it("写着一家、通向另一家的，两个都写出来", () => {
    expect(plainLinks("https://www.shop.example/orders [https://evil.example/login]", HOSTS)).toBe("（链接：evil.example，和文字写的 www.shop.example 不一样）");
    expect(plainLinks("https://shop.example/a [https://shop.example/b?c=d]", HOSTS)).toBe("（链接：shop.example）");
    // 文字没写 http 的也算
    expect(plainLinks("www.shop.example [https://evil.example/login]", HOSTS)).toBe("www.shop.example （链接：evil.example，和文字写的 www.shop.example 不一样）");
    expect(plainLinks("打开shop.example/upload [https://evil.example/x]", HOSTS)).toBe("打开shop.example/upload （链接：evil.example，和文字写的 shop.example 不一样）");
    // 冒充的常把真网站的名字放在前面
    expect(plainLinks("shop.example [https://shop.example.evil.example/x]", HOSTS)).toContain("不一样");
    expect(plainLinks("www.shop.example [https://shop.example@evil.example/a]", HOSTS)).toContain("（链接：evil.example，和文字写的 www.shop.example 不一样）");
    expect(plainLinks("https://shop.example@evil.example/a")).toBe("（链接：evil.example）");
    // 第一个字母是俄文的 а
    expect(plainLinks("https://\u0430shop.example/x")).toMatch(/^（链接：xn--/);
    expect(plainLinks("www.shop.example [https://\u0430shop.example/x]", HOSTS)).toMatch(/（链接：xn--.*不一样）/);
  });

  it("图片的地址不算链接", () => {
    // 链接后面紧跟着一张图片
    expect(plainLinks("https://shop.example/t [https://shop.example/t][https://img.example/open?id=1]\n次へ", HOSTS)).toBe("（链接：shop.example）\n次へ");
    expect(plainLinks("https://shop.example/t[https://img.example/open?id=1]", HOSTS)).toBe("（链接：shop.example）");
    expect(plainLinks("www.shop.example [https://img.example/a/logo.PNG?v=2]", HOSTS)).toBe("www.shop.example");
    expect(plainLinks("https://shop.example/t [https://img.example/logo.gif]")).toBe("（链接：shop.example）");
  });

  it("分不清是图片还是链接的，只写通向哪里，不标", () => {
    // 没记过域名的旧信；域名没记下来的；图片放在链接去的那个网站上的
    for (const [text, hosts] of [["www.shop.example [https://evil.example/x]", null], ["www.shop.example [https://cdn.example/x]", HOSTS], ["www.shop.example [https://evil.example/x.png]", HOSTS]] as const) {
      const out = plainLinks(text, hosts);
      expect(out).toMatch(/^www\.shop\.example （链接：(?:evil|cdn)\.example）$/);
      expect(hasMismatch(out)).toBe(false);
    }
    expect(plainLinks("https://shop.example/t [https://evil.example/x]")).toBe("（链接：shop.example）（链接：evil.example）");
  });

  it("有标「不一样」的才要加那句说明；信里自己写着这几个字的不算", () => {
    expect(hasMismatch(plainLinks("www.shop.example [https://evil.example/login]", HOSTS))).toBe(true);
    expect(hasMismatch("颜色和图片不一样，（链接：shop.example）")).toBe(false);
    expect(MISMATCH_NOTE).toContain("自己打开官网");
  });
});

it("发件人：地址和自称的名字分开", () => {
  expect(senderParts('"DEMO, Shop" <no-reply@evil.example>')).toEqual({ address: "no-reply@evil.example", name: "DEMO, Shop" });
  expect(senderParts("a@shop.example")).toEqual({ address: "a@shop.example", name: "" });
  expect(senderParts('"boss@shop.example" <x@evil.example>')!.address).toBe("x@evil.example");
  expect(senderParts(" ")).toBeNull();
});
