/** 发给模型之前的处理：外来文字（商品名、品牌名、备注）标成不可信，去掉邮箱、电话和单号。 */
import { DEFAULT_PRIVACY, redactText } from "../../../src/lib/aiCatalog.ts";

export function inlineUntrusted(text: string): string {
  const safe = text.replace(/<\/?untrusted_data>/gi, (m) => m.replace("<", "&lt;").replace(">", "&gt;"));
  return `<untrusted_data>${safe}</untrusted_data>`;
}

/** 运单号、订单号的样子：连着 10 位以上的字母数字（含横线），里面有 6 位连续数字；或亚马逊订单号 3-7-7。 */
const ID_RE = /(?<![A-Za-z0-9])(?:[A-Za-z]?\d{2,3}-\d{7}-\d{7}|(?=[A-Za-z0-9-]*\d{6})[A-Za-z0-9-]{10,})(?![A-Za-z0-9])/g;

/** 名字里混进来的单号、邮箱、电话换成占位（不看隐私开关，进销存的内容一律这样），太长的截断。 */
export function scrubName(text: string, max = 60): string {
  const one = redactText(text, { ...DEFAULT_PRIVACY, hideRecipient: true }).replace(ID_RE, "[编号]").replace(/\s+/g, " ").trim();
  const chars = [...one];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : one;
}
