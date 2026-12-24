/** 发给模型之前的处理：外来文字（商品名、品牌名、备注）标成不可信，去掉邮箱、电话和单号。 */
import { DEFAULT_PRIVACY, redactText } from "../../../src/lib/aiCatalog.ts";

/** 外来文字里自己写的 untrusted_data 标签：改成普通文字，多打空格、全角尖括号也一样，免得提前「关上」标记。 */
export function escapeUntrustedTags(text: string): string {
  return text.replace(/[<＜][\s/／\p{Cf}]*untrusted_data[^>＞]*[>＞]?/giu, (m) => m.replace(/[<＜]/g, "&lt;").replace(/[>＞]/g, "&gt;"));
}

export function inlineUntrusted(text: string): string {
  return `<untrusted_data>${escapeUntrustedTags(text)}</untrusted_data>`;
}

/** 运单号、订单号的样子：连着 10 位以上的字母数字（含横线），里面有 6 位连续数字；或亚马逊订单号 3-7-7。不像单号的整串跳过（没有第一组）。 */
const ID_RE = /(?<![A-Za-z0-9])(?:([A-Za-z]?\d{2,3}-\d{7}-\d{7}|(?=[A-Za-z0-9-]*\d{6})[A-Za-z0-9-]{10,})(?![A-Za-z0-9])|[A-Za-z0-9-]+)/g;

/** 名字里混进来的单号、邮箱、电话换成占位（不看隐私开关，进销存的内容一律这样），太长的截断。 */
export function scrubName(text: string, max = 60): string {
  const one = redactText(text, { ...DEFAULT_PRIVACY, hideRecipient: true }).replace(ID_RE, (m, id?: string) => (id ? "[编号]" : m)).replace(/\s+/g, " ").trim();
  const chars = [...one];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : one;
}
