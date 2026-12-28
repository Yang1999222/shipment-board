/**
 * 亚马逊自己给每个包裹的编号（v3.13.0）。
 *
 * 它的发货、配送信里没有快递单号，可是「追踪包裹」的链接里带着订单号、shipmentId、packageIndex：
 * 同一个包裹的几封信编号一样，一单分几个包裹发，编号各不一样。靠它认得出一封信说的是哪个包裹。
 * 编号只用来比是不是同一个，不显示，也查不了快递。
 */
import { orderNoKey } from "./orderNo.ts";

const LINK = /https?:\/\/[^\s<>"'[\]（）【】「」，。、]{1,3000}/gi;
const AMAZON = /(?:^|\.)amazon\.(?:co\.jp|de|co\.uk|com)$/i;
/** 真的信没有这么长、这么多链接，超过的不看 */
const TEXT_MAX = 200_000;
const LINKS_MAX = 300;

/** 链接常套在跳转网址里，参数编过一两次码。只还原英文数字和符号，乱写的 % 照原样留着 */
function decoded(url: string): string {
  let s = url;
  for (let i = 0; i < 3 && /%[0-7][0-9a-f]/i.test(s); i++) s = s.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return s;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

const param = (url: string, name: string, value: string) => new RegExp(`[?&;]${name}=(${value})(?![\\w-])`, "i").exec(url)?.[1];

/** 这封信说的是哪个包裹。没有编号、写着几个包裹的、链接是别的订单的，都是 null。 */
export function shopParcelIn(text: string | null | undefined, orderNo?: string | null): string | null {
  const body = String(text ?? "").slice(0, TEXT_MAX);
  if (!/shipmentId/i.test(body)) return null;
  const own = orderNoKey(orderNo);
  const found = new Set<string>();
  let n = 0;
  for (const [url] of body.matchAll(LINK)) {
    if (++n > LINKS_MAX) break;
    if (!/shipmentId/i.test(url) || !AMAZON.test(hostOf(url))) continue;
    const link = decoded(url);
    const id = param(link, "shipmentId", "[A-Za-z0-9]{4,40}");
    const about = orderNoKey(param(link, "orderId", "[A-Za-z0-9-]{6,40}"));
    if (!id || (own && about && about !== own)) continue;
    // 一个编号下分几箱的，再看是第几箱
    found.add(`${id}/${Number(param(link, "packageIndex", "\\d{1,3}") ?? 0)}`);
  }
  return found.size === 1 ? [...found][0]! : null;
}
