/**
 * v2.23.0「认不出的地名」：从一条认不出地名的物流里挑出像地名的词，给用户对应到地图上。
 *
 * 挑法（宁可少挑，不乱挑）：
 *  1. 括号里的：【广州白云镇中北路店】「Demo 分拨中心」[Hebron, KY]（物流里设施名多半这样写）。
 *  2. 中文以 市 / 省 / 县 / 区 / 镇 / 港 / 机场 / 口岸 / 分拨中心 / 转运中心 / 营业部 … 结尾的词。
 *  3. 英文 at / from / in 后面首字母大写的词组（Arrived at Hebron Hub → Hebron），以及「XXX, KY」这种城市 + 州。
 * 动词、方向（到达 / 离开 / 发往 …）和泛称（Facility / Hub / 中心 …）去掉；太短、纯数字、单号样子的不要。
 */

const ZH_SUFFIX =
  "(?:市|省|县|区|镇|乡|港|机场|口岸|分拨中心|转运中心|集散中心|处理中心|中转场|中转站|营业部|营业点|营业网点|网点|仓库|仓|站)";
const ZH_RE = new RegExp(`([\\u4e00-\\u9fa5]{1,10}?${ZH_SUFFIX})`, "g");
const ZH_LEAD = /^(?:快件|包裹|货物|已|正在|在|于|从|由|经|到达|离开|发往|送往|运往|进入|抵达|已到达|已离开|已发往|派送至|转运至|装车|卸车|揽收|收件|当前|目前|您的)+/;
const ZH_GENERIC = /^(?:分拨中心|转运中心|集散中心|处理中心|中转场|中转站|营业部|营业点|网点|仓库|仓|站|海关|口岸|机场|本市|本区|当地|目的地|始发地|派送站)$/;

const BRACKET_RE = /[【「[（(]([^】」\]）)]{2,40})[】」\]）)]/g;
const EN_AFTER_RE = /\b(?:at|from|in|via|arrived|departed)\s+((?:[A-Z][A-Za-z.'-]+)(?:\s+[A-Z][A-Za-z.'-]+){0,3})/g;
const EN_CITY_STATE_RE = /\b([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}),\s*([A-Z]{2})\b/g;
const EN_STOP = new Set(
  "the a an facility hub origin destination transit center centre local depot distribution sort sorting gateway warehouse post office station terminal international airport country customs processing delivery delivered shipment package parcel express service network your our sf ups usps dhl fedex ems export import line haul linehaul carrier courier partner agent operations operation unit sorting".split(" "),
);

const tidyEn = (s: string) => {
  const words = s.split(/\s+/).filter(Boolean);
  while (words.length && EN_STOP.has(words[words.length - 1]!.toLowerCase())) words.pop();
  while (words.length && EN_STOP.has(words[0]!.toLowerCase())) words.shift();
  return words.join(" ");
};

const looksLikeCode = (s: string) => /\d{4,}/.test(s) || /^(?=.*\d)[A-Z0-9-]{8,}$/.test(s);

function keep(word: string): string | null {
  const w = word.trim().replace(/\s+/g, " ").replace(/^[,.\s-]+|[,.\s-]+$/g, "");
  if (w.length < 2 || w.length > 30) return null;
  if (looksLikeCode(w)) return null;
  if (/^[\x20-\x7e]+$/.test(w)) {
    if (w.length < 3) return null;
    if (w.split(" ").every((x) => EN_STOP.has(x.toLowerCase()))) return null;
  }
  return w;
}

/** 一段物流文字里像地名的词（去重，按出现顺序）。 */
export function candidateWords(text: string | null | undefined): string[] {
  // 一条物流没有这么长的，再长只看前面
  const t = String(text || "").slice(0, 2000);
  if (!t) return [];
  const out: string[] = [];
  const add = (w: string | null) => {
    if (w && !out.includes(w)) out.push(w);
  };
  for (const m of t.matchAll(BRACKET_RE)) {
    const inner = m[1]!.trim();
    add(keep(/[一-龥]/.test(inner) ? inner : tidyEn(inner)));
  }
  const noBrackets = t.replace(BRACKET_RE, " ");
  for (const m of noBrackets.matchAll(ZH_RE)) {
    const w = m[1]!.replace(ZH_LEAD, "");
    if (!w || ZH_GENERIC.test(w)) continue;
    add(keep(w));
  }
  for (const m of noBrackets.matchAll(EN_CITY_STATE_RE)) add(keep(`${tidyEn(m[1]!)}, ${m[2]}`));
  for (const m of noBrackets.matchAll(EN_AFTER_RE)) add(keep(tidyEn(m[1]!)));
  return out;
}
