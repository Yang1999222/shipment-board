/** 邮箱服务商名单（shared/mailProviders.ts）之外的小工具：分组、来源名、按 id 或服务器找。 */
import { MAIL_PROVIDERS, type MailProvider } from "../mailProviders.ts";

export function mailProvider(id: string | null | undefined): MailProvider | undefined {
  return MAIL_PROVIDERS.find((p) => p.id === id);
}

export function providerForHost(host: string | null | undefined): MailProvider | undefined {
  const h = String(host || "").trim().toLowerCase();
  return h ? MAIL_PROVIDERS.find((p) => p.host === h) : undefined;
}

/** 选单里放在「海外」的；其余是国内，「其他邮箱」单独一组。 */
const OVERSEAS = new Set(["gmail", "outlook", "icloud", "yahoo", "yahoo-jp", "gmx", "gmx-com", "webde", "zoho"]);

export const MAIL_GROUPS: { label: string; providers: MailProvider[] }[] = [
  { label: "国内", providers: MAIL_PROVIDERS.filter((p) => p.id !== "custom" && !OVERSEAS.has(p.id)) },
  { label: "海外", providers: MAIL_PROVIDERS.filter((p) => OVERSEAS.has(p.id)) },
  { label: "其他", providers: MAIL_PROVIDERS.filter((p) => p.id === "custom") },
];

/** 这几家（或其中一部分账号）填的是账号密码，没有单独的授权码。 */
const PASSWORD_OK = new Set(["exmail", "qiye163", "aliyun", "yahoo-jp", "zoho", "custom"]);

export function takesPassword(id: string | null | undefined): boolean {
  return PASSWORD_OK.has(String(id || ""));
}

/** 来源记录里的 source 值。QQ 沿用早年的写法。 */
export function mailSourceOf(provider: string | null | undefined): string {
  return provider === "qq" ? "qq_mail" : provider || "mail";
}

/** 所有邮箱来源的 source 值：判断同一封信是不是从别的邮箱进来过。 */
export const MAIL_SOURCES: string[] = [...MAIL_PROVIDERS.map((p) => mailSourceOf(p.id)), "mail"];
