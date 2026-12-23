/** v3.4.0 邮箱服务商名单。全是编造的地址。 */
import { describe, expect, it } from "vitest";
import { MAIL_PROVIDERS, providerForAddress } from "../shared/mailProviders.ts";

describe("邮箱服务商名单", () => {
  it("id 和后缀都不重复；用户设置里存着的 id 还在", () => {
    const ids = MAIL_PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["qq", "163", "126", "gmail", "outlook", "custom"]));
    const domains = MAIL_PROVIDERS.flatMap((p) => p.domains);
    expect(new Set(domains).size).toBe(domains.length);
  });

  it("按后缀自动选，不分大小写；认不出就不猜", () => {
    const id = (a: string) => providerForAddress(a)?.id ?? null;
    expect(id("demo@qq.com")).toBe("qq");
    expect(id(" Demo@Gmail.COM ")).toBe("gmail");
    for (const a of ["", "demo", "@qq.com", "demo@", "demo@example.com", "demo@notqq.com", "demo@qq.com.example.com"]) expect(id(a), a).toBeNull();
  });
});
