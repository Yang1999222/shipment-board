/** v3.4.0 邮箱服务商名单之外的小工具：来源名、分组。 */
import { describe, expect, it } from "vitest";
import { MAIL_PROVIDERS } from "../shared/mailProviders.ts";
import { MAIL_GROUPS, MAIL_SOURCES, mailSourceOf, providerForHost } from "../shared/domain/mailSources.ts";

describe("邮箱来源和分组", () => {
  it("source names stay as they were stored before", () => {
    expect(mailSourceOf("qq")).toBe("qq_mail");
    expect(mailSourceOf("163")).toBe("163");
    expect(mailSourceOf(null)).toBe("mail");
    expect(MAIL_SOURCES).toContain("qq_mail");
    expect(MAIL_SOURCES).not.toContain("manual");
  });

  it("every provider is in exactly one group of the list", () => {
    expect(MAIL_GROUPS.flatMap((g) => g.providers.map((p) => p.id)).sort()).toEqual(MAIL_PROVIDERS.map((p) => p.id).sort());
  });

  it("finds the provider by server; an empty or unknown server is nobody's", () => {
    expect(providerForHost("IMAP.QQ.com")?.id).toBe("qq");
    expect(providerForHost("")).toBeUndefined();
    expect(providerForHost("imap.example.com")).toBeUndefined();
  });
});
