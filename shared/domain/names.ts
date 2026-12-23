/** v3.7 平台写法统一：同一个平台的几种写法（大小写、空格、中文叫法）显示和存成一种。 */
import { AMAZON_SITES, siteFromPlatform } from "./amazonSite.ts";

const tidy = (s: string | null | undefined) => String(s ?? "").normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();

/** 存库和显示用的名字：亚马逊四站统一成 Amazon.co.jp 这种，别的只去掉多余空白。 */
export function platformName(raw: string | null | undefined): string {
  const site = siteFromPlatform(tidy(raw));
  return site ? AMAZON_SITES[site].platform : tidy(raw);
}

/** 分组、筛选、比较用：「HumeHealth」和「Hume Health」是同一个。 */
export const platformKey = (raw: string | null | undefined): string => platformName(raw).replace(/\s/g, "").toLowerCase();
