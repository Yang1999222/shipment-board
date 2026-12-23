/** v3.4.0 邮箱服务商目录：地址认服务商、按后缀分服务器、每家都有官方依据。 */
import { describe, expect, it } from "vitest";
import { MAIL_PROVIDERS, MAIL_SOURCES, mailHostFor, mailProvider, mailSourceOf, providerForAddress } from "../shared/domain/mailProviders.ts";

const hostOf = (address: string) => {
  const p = providerForAddress(address);
  return p ? mailHostFor(p, address) : null;
};

describe("邮箱服务商目录", () => {
  it("knows the provider and server from the address", () => {
    expect(hostOf("you@QQ.com ")).toBe("imap.qq.com");
    expect(hostOf("you@foxmail.com")).toBe("imap.qq.com");
    expect(hostOf("you@yeah.net")).toBe("imap.yeah.net");
    expect(hostOf("you@139.com")).toBe("imap.139.com");
    expect(hostOf("you@me.com")).toBe("imap.mail.me.com");
    expect(hostOf("you@yahoo.com")).toBe("imap.mail.yahoo.com");
    expect(hostOf("you@yahoo.co.jp")).toBe("imap.mail.yahoo.co.jp");
    // 同一家按后缀分服务器
    expect(hostOf("you@sina.com")).toBe("imap.sina.com");
    expect(hostOf("you@sina.cn")).toBe("imap.sina.cn");
    expect(hostOf("you@vip.sina.com")).toBe("imap.vip.sina.com");
    expect(hostOf("you@gmx.de")).toBe("imap.gmx.net");
    expect(hostOf("you@gmx.com")).toBe("imap.gmx.com");
    // 公司域名、没列的：认不出来，自己选
    expect(hostOf("you@example.com")).toBeNull();
    expect(hostOf("you@sohu.com")).toBeNull();
    expect(hostOf("you")).toBeNull();
  });

  it("every listed provider has an https help page, a TLS port, steps or a reason", () => {
    for (const p of MAIL_PROVIDERS) {
      if (p.id === "custom") continue;
      expect(p.docs, p.id).toMatch(/^https:\/\//);
      expect(p.url, p.id).toMatch(/^https:\/\//);
      expect(p.port, p.id).toBe(993);
      expect(p.host, p.id).toMatch(/^[a-z0-9.-]+\.[a-z]+$/);
      expect((p.unsupported?.steps ?? p.steps).length, p.id).toBeGreaterThan(1);
    }
    expect(new Set(MAIL_PROVIDERS.map((p) => p.id)).size).toBe(MAIL_PROVIDERS.length);
    const domains = MAIL_PROVIDERS.flatMap((p) => p.domains);
    expect(new Set(domains).size).toBe(domains.length);
  });

  it("Outlook is explained, not offered", () => {
    expect(mailProvider("outlook")?.unsupported?.steps.join("")).toContain("转发");
    expect(providerForAddress("you@hotmail.com")?.unsupported).toBeTruthy();
  });

  it("source names stay as they were stored before", () => {
    expect(mailSourceOf("qq")).toBe("qq_mail");
    expect(mailSourceOf("163")).toBe("163");
    expect(mailSourceOf(null)).toBe("mail");
    expect(MAIL_SOURCES).toContain("qq_mail");
    expect(MAIL_SOURCES).not.toContain("manual");
  });
});
