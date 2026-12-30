/**
 * v2.22.0 运输地图：看板自带的地名表（常见城市、口岸、机场、转运仓所在地），
 * 把物流文字里的地名换成经纬度。不连外网、不把地址发给别人；只到城市一级。
 *
 * tier：0 城市 / 机场 / 口岸，1 省 / 州，2 国家。一段文字里先认城市，认不到再认省、国家。
 * 拉丁字母的别名按整词、不分大小写；全大写的三字代码（机场）区分大小写，免得把普通单词认成机场。
 */
export type Place = {
  key: string;
  label: string;
  /** 国家 / 地区代码（CN、JP、US…）；自定义地点也可以是别的 */
  country: string;
  lat: number;
  lon: number;
  tier: 0 | 1 | 2;
  aliases: string[];
};

const P = (key: string, label: string, country: Place["country"], lat: number, lon: number, aliases: string[], tier: Place["tier"] = 0): Place => ({
  key,
  label,
  country,
  lat,
  lon,
  tier,
  aliases: [label, ...aliases],
});

export const PLACES: Place[] = [
  // 中国大陆
  P("shanghai", "上海", "CN", 31.23, 121.47, ["Shanghai", "浦东", "Pudong", "虹桥", "PVG", "SHA"]),
  P("beijing", "北京", "CN", 39.9, 116.4, ["Beijing", "PEK", "PKX"]),
  P("guangzhou", "广州", "CN", 23.13, 113.26, ["Guangzhou", "白云机场"]),
  P("shenzhen", "深圳", "CN", 22.54, 114.06, ["Shenzhen", "SZX"]),
  P("hangzhou", "杭州", "CN", 30.27, 120.16, ["Hangzhou", "萧山", "HGH"]),
  P("ningbo", "宁波", "CN", 29.87, 121.55, ["Ningbo", "北仑", "鄞州", "NGB"]),
  P("suzhou", "苏州", "CN", 31.3, 120.58, ["Suzhou", "昆山"]),
  P("nanjing", "南京", "CN", 32.06, 118.8, ["Nanjing"]),
  P("tianjin", "天津", "CN", 39.13, 117.2, ["Tianjin"]),
  P("chongqing", "重庆", "CN", 29.56, 106.55, ["Chongqing"]),
  P("chengdu", "成都", "CN", 30.66, 104.07, ["Chengdu"]),
  P("wuhan", "武汉", "CN", 30.59, 114.3, ["Wuhan"]),
  P("xian", "西安", "CN", 34.34, 108.94, ["Xi'an", "Xian"]),
  P("xiamen", "厦门", "CN", 24.48, 118.09, ["Xiamen"]),
  P("qingdao", "青岛", "CN", 36.07, 120.38, ["Qingdao"]),
  P("dalian", "大连", "CN", 38.91, 121.6, ["Dalian"]),
  P("zhengzhou", "郑州", "CN", 34.75, 113.62, ["Zhengzhou"]),
  P("changsha", "长沙", "CN", 28.23, 112.94, ["Changsha"]),
  P("fuzhou", "福州", "CN", 26.07, 119.3, ["Fuzhou"]),
  P("dongguan", "东莞", "CN", 23.02, 113.75, ["Dongguan"]),
  P("foshan", "佛山", "CN", 23.02, 113.12, ["Foshan"]),
  P("wuxi", "无锡", "CN", 31.49, 120.31, ["Wuxi"]),
  P("hefei", "合肥", "CN", 31.82, 117.23, ["Hefei"]),
  P("jinan", "济南", "CN", 36.65, 117.12, ["Jinan"]),
  P("shenyang", "沈阳", "CN", 41.8, 123.43, ["Shenyang"]),
  P("harbin", "哈尔滨", "CN", 45.8, 126.53, ["Harbin"]),
  P("kunming", "昆明", "CN", 25.04, 102.71, ["Kunming"]),
  P("nanning", "南宁", "CN", 22.82, 108.32, ["Nanning"]),
  P("yiwu", "义乌", "CN", 29.31, 120.08, ["Yiwu"]),
  P("jinhua", "金华", "CN", 29.08, 119.65, ["Jinhua"]),
  P("wenzhou", "温州", "CN", 28.0, 120.67, ["Wenzhou"]),
  P("jiaxing", "嘉兴", "CN", 30.75, 120.75, ["Jiaxing"]),
  P("shaoxing", "绍兴", "CN", 30.0, 120.58, ["Shaoxing"]),
  P("hongkong", "香港", "HK", 22.32, 114.17, ["Hong Kong", "HongKong", "葵涌", "HKG"]),
  P("macau", "澳门", "MO", 22.2, 113.55, ["Macau", "Macao"]),
  P("taipei", "台北", "TW", 25.03, 121.56, ["Taipei", "桃园", "Taoyuan", "TPE"]),
  // 省（只在认不到城市时用）
  P("zhejiang", "浙江", "CN", 29.5, 120.2, ["Zhejiang"], 1),
  P("jiangsu", "江苏", "CN", 32.5, 119.5, ["Jiangsu"], 1),
  P("guangdong", "广东", "CN", 23.4, 113.5, ["Guangdong"], 1),
  P("fujian", "福建", "CN", 26.0, 118.5, ["Fujian"], 1),
  P("shandong", "山东", "CN", 36.4, 118.5, ["Shandong"], 1),
  P("sichuan", "四川", "CN", 30.6, 103.5, ["Sichuan"], 1),
  P("hubei", "湖北", "CN", 30.9, 112.3, ["Hubei"], 1),
  P("henan", "河南", "CN", 34.0, 113.5, ["Henan"], 1),
  P("hunan", "湖南", "CN", 27.6, 112.0, ["Hunan"], 1),
  P("anhui", "安徽", "CN", 31.8, 117.2, ["Anhui"], 1),
  P("taiwan", "台湾", "TW", 23.7, 121.0, ["Taiwan", "臺灣"], 1),
  // 日本
  P("tokyo", "东京", "JP", 35.68, 139.69, ["東京", "Tokyo"]),
  P("narita", "成田", "JP", 35.77, 140.39, ["Narita", "NRT"]),
  P("haneda", "羽田", "JP", 35.55, 139.78, ["Haneda", "HND"]),
  P("osaka", "大阪", "JP", 34.69, 135.5, ["Osaka"]),
  P("kansai", "关西机场", "JP", 34.43, 135.24, ["関西空港", "関西国際空港", "关西", "Kansai", "KIX"]),
  P("chiba", "千叶", "JP", 35.61, 140.12, ["千葉", "Chiba"]),
  P("saitama", "埼玉", "JP", 35.86, 139.65, ["Saitama"]),
  P("yokohama", "横滨", "JP", 35.44, 139.64, ["横浜", "Yokohama", "神奈川", "Kanagawa"]),
  P("nagoya", "名古屋", "JP", 35.18, 136.91, ["Nagoya", "愛知", "爱知"]),
  P("fukuoka", "福冈", "JP", 33.59, 130.4, ["福岡", "Fukuoka"]),
  P("sapporo", "札幌", "JP", 43.06, 141.35, ["Sapporo", "北海道", "Hokkaido"]),
  P("kyoto", "京都", "JP", 35.01, 135.77, ["Kyoto"]),
  P("kobe", "神户", "JP", 34.69, 135.2, ["神戸", "Kobe", "兵庫", "兵库"]),
  P("okinawa", "冲绳", "JP", 26.21, 127.68, ["沖縄", "Okinawa", "那覇", "那霸"]),
  // 韩国
  P("seoul", "首尔", "KR", 37.57, 126.98, ["서울", "Seoul", "仁川", "Incheon", "ICN"]),
  P("busan", "釜山", "KR", 35.18, 129.08, ["부산", "Busan"]),
  // 美国
  P("delaware", "特拉华", "US", 39.16, -75.52, ["特拉华州", "Delaware", "Wilmington", "New Castle"], 1),
  P("oregon", "俄勒冈", "US", 45.52, -122.68, ["俄勒冈州", "Oregon", "Portland"], 1),
  P("newyork", "纽约", "US", 40.71, -74.0, ["New York", "JFK", "NYC"]),
  P("newjersey", "新泽西", "US", 40.73, -74.17, ["New Jersey", "Newark", "EWR"]),
  P("losangeles", "洛杉矶", "US", 34.05, -118.24, ["Los Angeles", "LAX"]),
  P("sanfrancisco", "旧金山", "US", 37.77, -122.42, ["San Francisco", "SFO"]),
  P("seattle", "西雅图", "US", 47.61, -122.33, ["Seattle"]),
  P("chicago", "芝加哥", "US", 41.88, -87.63, ["Chicago", "ORD"]),
  P("louisville", "路易斯维尔", "US", 38.25, -85.76, ["Louisville", "SDF"]),
  P("memphis", "孟菲斯", "US", 35.15, -90.05, ["Memphis", "MEM"]),
  P("cincinnati", "辛辛那提", "US", 39.1, -84.51, ["Cincinnati", "CVG"]),
  P("anchorage", "安克雷奇", "US", 61.22, -149.9, ["Anchorage", "ANC"]),
  P("dallas", "达拉斯", "US", 32.78, -96.8, ["Dallas"]),
  P("miami", "迈阿密", "US", 25.76, -80.19, ["Miami", "MIA"]),
  P("atlanta", "亚特兰大", "US", 33.75, -84.39, ["Atlanta"]),
  P("honolulu", "檀香山", "US", 21.31, -157.86, ["Honolulu", "夏威夷", "Hawaii"]),
  P("california", "加州", "US", 36.78, -119.42, ["加利福尼亚", "California"], 1),
  P("texas", "得州", "US", 31.97, -99.9, ["得克萨斯", "Texas"], 1),
  // 其他
  P("vancouver", "温哥华", "CA", 49.28, -123.12, ["Vancouver"]),
  P("toronto", "多伦多", "CA", 43.65, -79.38, ["Toronto"]),
  P("singapore", "新加坡", "SG", 1.35, 103.82, ["Singapore"]),
  P("bangkok", "曼谷", "TH", 13.76, 100.5, ["Bangkok"]),
  P("kualalumpur", "吉隆坡", "MY", 3.14, 101.69, ["Kuala Lumpur"]),
  P("sydney", "悉尼", "AU", -33.87, 151.21, ["Sydney"]),
  P("melbourne", "墨尔本", "AU", -37.81, 144.96, ["Melbourne"]),
  P("auckland", "奥克兰", "NZ", -36.85, 174.76, ["Auckland"]),
  P("london", "伦敦", "GB", 51.51, -0.13, ["London", "LHR"]),
  P("frankfurt", "法兰克福", "DE", 50.11, 8.68, ["Frankfurt", "FRA"]),
  P("paris", "巴黎", "FR", 48.86, 2.35, ["Paris", "CDG"]),
  P("amsterdam", "阿姆斯特丹", "NL", 52.37, 4.9, ["Amsterdam", "AMS"]),
  // 国家（最后才用）
  P("cn", "中国", "CN", 33.5, 112.0, ["China", "中国大陆", "国内"], 2),
  P("jp", "日本", "JP", 36.2, 138.25, ["Japan"], 2),
  P("kr", "韩国", "KR", 36.5, 127.9, ["South Korea", "Korea"], 2),
  P("us", "美国", "US", 39.5, -98.35, ["USA", "United States"], 2),
];

/** 国家 / 地区代码的中文名 */
export const COUNTRY_LABEL: Record<string, string> = {
  CN: "中国大陆",
  HK: "香港",
  MO: "澳门",
  TW: "台湾",
  JP: "日本",
  KR: "韩国",
  US: "美国",
  CA: "加拿大",
  SG: "新加坡",
  TH: "泰国",
  MY: "马来西亚",
  AU: "澳大利亚",
  NZ: "新西兰",
  GB: "英国",
  DE: "德国",
  FR: "法国",
  NL: "荷兰",
};

const BY_KEY = new Map(PLACES.map((p) => [p.key, p]));

export function placeByKey(key: string | null | undefined): Place | null {
  return key ? BY_KEY.get(key) || CUSTOM_BY_KEY.get(key) || null : null;
}

type Matcher = { place: Place; test: (text: string) => number };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function matcherFor(alias: string): (text: string) => number {
  if (/^[A-Z]{3}$/.test(alias)) {
    const re = new RegExp(`(^|[^A-Za-z])${alias}($|[^A-Za-z])`);
    return (t) => {
      const m = re.exec(t);
      return m ? m.index + m[1]!.length : -1;
    };
  }
  if (/^[A-Za-z' .-]+$/.test(alias)) {
    const re = new RegExp(`(^|[^A-Za-z])${escape(alias)}($|[^A-Za-z])`, "i");
    return (t) => {
      const m = re.exec(t);
      return m ? m.index + m[1]!.length : -1;
    };
  }
  return (t) => t.indexOf(alias);
}

const MATCHERS: Matcher[] = PLACES.flatMap((place) => place.aliases.map((a) => ({ place, test: matcherFor(a) })));

// ---- v2.23.0 自定义地名（用户在运输地图「认不出的地名」里加的）----

/** 和 server/services/customPlaces.ts、GET /api/transit-map 的 customPlaces 对应。 */
export type CustomPlace = {
  id: string;
  alias: string;
  /** 就是自带表里的这个地方；null = 新地点（用 label / lat / lon） */
  placeKey: string | null;
  label: string | null;
  lat: number | null;
  lon: number | null;
  country: string | null;
  ignored: boolean;
};

let CUSTOM_MATCHERS: Matcher[] = [];
let CUSTOM_BY_KEY = new Map<string, Place>();
let IGNORED: string[] = [];

export const customKey = (id: string) => `custom-${id}`;

/** 自定义地点（新地点那种）变成 Place；就是自带地点的那种返回自带的。不完整的 null。 */
export function customToPlace(c: CustomPlace): Place | null {
  if (c.ignored) return null;
  if (c.placeKey) return BY_KEY.get(c.placeKey) || null;
  if (c.lat == null || c.lon == null || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
  const label = (c.label || c.alias).trim();
  return { key: customKey(c.id), label, country: (c.country || "").toUpperCase() || "??", lat: c.lat, lon: c.lon, tier: 0, aliases: [c.alias] };
}

/** 换上这一批自定义地名（服务端每次算之前、前端拿到数据后各调一次）。 */
export function setCustomPlaces(list: CustomPlace[]) {
  const byKey = new Map<string, Place>();
  const matchers: Matcher[] = [];
  const ignored: string[] = [];
  for (const c of list) {
    const alias = c.alias.trim();
    if (!alias) continue;
    if (c.ignored) {
      ignored.push(alias.toLowerCase());
      continue;
    }
    const place = customToPlace(c);
    if (!place) continue;
    if (!c.placeKey) byKey.set(place.key, place);
    matchers.push({ place, test: matcherFor(alias) });
  }
  CUSTOM_BY_KEY = byKey;
  CUSTOM_MATCHERS = matchers;
  IGNORED = ignored;
}

/** 这个词被标成「不是地名」了吗。 */
export const isIgnoredWord = (word: string) => IGNORED.includes(word.trim().toLowerCase());

/** 自定义地名优先（用户自己说的），取文字里最靠前的一个。 */
function customIn(t: string): Place | null {
  let best: { place: Place; pos: number } | null = null;
  for (const m of CUSTOM_MATCHERS) {
    const pos = m.test(t);
    if (pos >= 0 && (!best || pos < best.pos)) best = { place: m.place, pos };
  }
  return best?.place || null;
}

/** 一段文字里的地名：先认城市，再认省 / 州，最后认国家；同一级取最靠前的。认不到 null。 */
export function placeIn(text: string | null | undefined): Place | null {
  const t = String(text || "");
  if (!t) return null;
  const custom = customIn(t);
  if (custom) return custom;
  let best: { place: Place; pos: number } | null = null;
  for (const m of MATCHERS) {
    const pos = m.test(t);
    if (pos < 0) continue;
    if (!best || m.place.tier < best.place.tier || (m.place.tier === best.place.tier && pos < best.pos)) best = { place: m.place, pos };
  }
  return best?.place || null;
}

/** 这段文字说的是哪个国家 / 地区（代码）：「日本」「中国香港」「US」「大阪仓」。认不出 null。 */
export function countryIn(text: string | null | undefined): string | null {
  const t = String(text || "").trim();
  if (COUNTRY_LABEL[t.toUpperCase()]) return t.toUpperCase();
  return Object.keys(COUNTRY_LABEL).find((code) => t.includes(COUNTRY_LABEL[code]!)) ?? placeIn(t)?.country ?? null;
}

/** 「发往 / 运往 / to …」后面是下一站，不是现在在哪。 */
const HEADING_RE = /(发往|送往|飞往|前往|运往|转往|转运至|运至|寄往|\bto\b|→|->)/i;

/**
 * 一条物流在哪：只看「发往…」之前的部分；前面认不出就当不知道（不拿下一站当现在的位置）。
 * 先看摘要，摘要认不出再看原文。
 */
export function eventPlace(summary: string | null | undefined, raw?: string | null): Place | null {
  for (const text of [summary, raw]) {
    const t = String(text || "");
    if (!t) continue;
    const m = HEADING_RE.exec(t);
    const head = m ? t.slice(0, m.index) : t;
    const hit = placeIn(head);
    if (hit) return hit;
    if (m) return null;
  }
  return null;
}
