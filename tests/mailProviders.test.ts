/** v3.4.0 邮箱服务商名单。全是编造的地址，不连网。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAIL_PROVIDERS, providerForAddress } from "../shared/mailProviders.ts";

const listed = MAIL_PROVIDERS.filter((p) => p.id !== "custom");
const id = (a: string) => providerForAddress(a)?.id ?? null;
/** 依据只认服务商自己的网站；加新的一家要在这里写明是谁的 */
const OFFICIAL_SITES = ["mail.qq.com", "work.weixin.qq.com", "163.com", "aliyun.com", "sina.com.cn", "sohu.com", "10086.cn", "help.189.cn", "developers.google.com", "support.microsoft.com", "support.apple.com", "help.yahoo.com", "support.yahoo-net.jp", "gmx.net", "gmx.com", "web.de", "zoho.com"];

describe("邮箱服务商名单", () => {
  it("id 和后缀都不重复；用户设置里存着的 id 和地址没变", () => {
    const ids = MAIL_PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const domains = MAIL_PROVIDERS.flatMap((p) => p.domains);
    expect(new Set(domains).size).toBe(domains.length);
    const host = (x: string) => MAIL_PROVIDERS.find((p) => p.id === x)?.host;
    expect(["qq", "163", "126", "gmail", "outlook", "custom"].map(host)).toEqual(["imap.qq.com", "imap.163.com", "imap.126.com", "imap.gmail.com", "outlook.office365.com", ""]);
    expect(ids.at(-1)).toBe("custom");
  });

  it("每一家都有加密端口、步骤、设置网址和服务商自己的说明页", () => {
    for (const p of listed) {
      expect(p.host, p.id).toMatch(/^[a-z0-9.-]+\.[a-z]+$/);
      expect(p.port, p.id).toBe(993);
      expect(p.steps.length, p.id).toBeGreaterThan(1);
      expect(p.url, p.id).toMatch(/^https:\/\//);
      expect(p.urlLabel, p.id).not.toBe("");
      const site = new URL(p.official ?? "").hostname;
      expect(OFFICIAL_SITES.some((s) => site === s || site.endsWith(`.${s}`)), `${p.id} ${site}`).toBe(true);
      for (const d of p.domains) expect(d, p.id).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
  });

  it("接不了的写明原因和别的办法；目前只有 Outlook", () => {
    expect(listed.filter((p) => !p.supported).map((p) => p.id)).toEqual(["outlook"]);
    const o = MAIL_PROVIDERS.find((p) => p.id === "outlook")!;
    expect(o.note).toMatch(/OAuth2.*重定向/);
    expect(o.steps.join()).toContain("重定向到");
  });

  it("按后缀自动选，不分大小写；vip 这类后缀各归各家", () => {
    const want: Record<string, string> = {
      "demo@qq.com": "qq", "demo@vip.qq.com": "qq", "demo@foxmail.com": "qq", " Demo@Gmail.COM ": "gmail", "demo@googlemail.com": "gmail", "demo@163.com": "163", "demo@VIP.163.com": "vip163", "demo@vip.126.com": "vip126", "demo@yeah.net": "yeah",
      "demo@sina.cn": "sina-cn", "demo@vip.sina.com": "sina-vip", "demo@vip.sina.cn": "sina-vip-cn", "13800000000@139.com": "139", "demo@189.cn": "189", "demo@me.com": "icloud", "demo@yahoo.com": "yahoo", "demo@yahoo.co.jp": "yahoo-jp", "demo@gmx.de": "gmx", "demo@gmx.com": "gmx-com", "demo@hotmail.com": "outlook",
    };
    for (const [a, p] of Object.entries(want)) expect(id(a), a).toBe(p);
  });

  it("认不出就不猜：公司域名、只是长得像的、不完整的", () => {
    for (const a of ["", "demo", "@qq.com", "demo@", "demo@example.com", "demo@notqq.com", "demo@qq.com.example.com", "demo@mail.163.com"]) expect(id(a), a).toBeNull();
  });

  it("文档里每一家都有一行，地址、依据和名单一致", () => {
    const rows = readFileSync(new URL("../docs/MAIL_PROVIDERS.md", import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("| "));
    for (const p of listed) expect(rows.some((l) => l.includes(`\`${p.id}\``) && l.includes(p.host) && l.includes(p.official!)), p.id).toBe(true);
  });
});
