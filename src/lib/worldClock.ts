/**
 * v2.57.0 世界时间（Stitch「主界面 · 世界时间」）：顶栏时钟按钮 + 下拉面板。
 *
 * - 时区用 IANA 名字（Intl 算偏移），夏令时按当地规则自动切换。
 * - 以北京时间为基准：显示和北京的时差、是不是前一天 / 后一天、当地是工作时间还是深夜；
 *   转运仓所在城市显示「仓库工作时间」或「仓库已下班 · X 小时 Y 分后开门」（周一到周五，默认 9–18 点）。
 * - 城市列表、顺序、置顶到顶栏的城市、工作时间存在浏览器（localStorage），不进服务端。
 * - 转运仓（设置的仓库所在城市 / 国家）和发货地（订单平台里的国家）对应的城市自动加入，删掉后不再自动加。
 */

export type City = {
  id: string;
  name: string;
  /** 国家 / 地区（「美国东部」「日本」） */
  region: string;
  tz: string;
  /** 匹配仓库城市 / 国家用（小写比较） */
  aliases: string[];
  /** 固定备注（如「MyUS 美国仓」） */
  note?: string;
  /** 是转运仓所在地：显示仓库开门状态 */
  warehouse?: boolean;
};

export const CITIES: City[] = [
  { id: "beijing", name: "北京", region: "中国", tz: "Asia/Shanghai", aliases: ["北京", "beijing"] },
  { id: "delaware", name: "特拉华", region: "美国东部", tz: "America/New_York", aliases: ["特拉华", "delaware", "wilmington", "威明顿"], note: "MyUS 美国仓", warehouse: true },
  { id: "newyork", name: "纽约", region: "美国东部", tz: "America/New_York", aliases: ["纽约", "new york", "new jersey", "新泽西"] },
  { id: "losangeles", name: "洛杉矶", region: "美国西部", tz: "America/Los_Angeles", aliases: ["洛杉矶", "los angeles", "california", "加州"] },
  { id: "portland", name: "波特兰", region: "美国西部", tz: "America/Los_Angeles", aliases: ["波特兰", "portland", "oregon", "俄勒冈"] },
  { id: "london", name: "伦敦", region: "英国", tz: "Europe/London", aliases: ["伦敦", "london"] },
  { id: "frankfurt", name: "法兰克福", region: "德国", tz: "Europe/Berlin", aliases: ["法兰克福", "frankfurt", "柏林", "berlin"] },
  { id: "paris", name: "巴黎", region: "法国", tz: "Europe/Paris", aliases: ["巴黎", "paris"] },
  { id: "tokyo", name: "东京", region: "日本", tz: "Asia/Tokyo", aliases: ["东京", "tokyo", "千叶", "chiba", "大阪", "osaka"] },
  { id: "seoul", name: "首尔", region: "韩国", tz: "Asia/Seoul", aliases: ["首尔", "seoul", "仁川", "incheon"] },
  { id: "hongkong", name: "香港", region: "中国香港", tz: "Asia/Hong_Kong", aliases: ["香港", "hong kong"] },
  { id: "taipei", name: "台北", region: "中国台湾", tz: "Asia/Taipei", aliases: ["台北", "taipei"] },
  { id: "singapore", name: "新加坡", region: "新加坡", tz: "Asia/Singapore", aliases: ["新加坡", "singapore"] },
  { id: "sydney", name: "悉尼", region: "澳大利亚", tz: "Australia/Sydney", aliases: ["悉尼", "sydney"] },
  { id: "toronto", name: "多伦多", region: "加拿大东部", tz: "America/Toronto", aliases: ["多伦多", "toronto"] },
  { id: "vancouver", name: "温哥华", region: "加拿大西部", tz: "America/Vancouver", aliases: ["温哥华", "vancouver"] },
  { id: "dubai", name: "迪拜", region: "阿联酋", tz: "Asia/Dubai", aliases: ["迪拜", "dubai"] },
];

export const BASE_CITY = "beijing";
export const DEFAULT_CITIES = ["beijing", "delaware", "losangeles", "london", "frankfurt", "tokyo", "sydney"];
export const cityById = (id: string) => CITIES.find((c) => c.id === id);

const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export type Zoned = { y: number; mo: number; d: number; hh: number; mm: number; wd: number; offsetMin: number };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    fmtCache.set(tz, f);
  }
  return f;
}

/** 某个时区在某一刻的当地日期时间和 UTC 偏移（分钟） */
export function zoned(tz: string, ms: number): Zoned {
  const p: Record<string, number> = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour! % 24, p.minute!, p.second!);
  const offsetMin = Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
  return { y: p.year!, mo: p.month!, d: p.day!, hh: p.hour! % 24, mm: p.minute!, wd: new Date(Date.UTC(p.year!, p.month! - 1, p.day!)).getUTCDay(), offsetMin };
}

/** 这一刻是不是夏令时（偏移比这年 1 月、7 月里小的那个大） */
export function isDst(tz: string, ms: number): boolean {
  const y = new Date(ms).getUTCFullYear();
  const std = Math.min(zoned(tz, Date.UTC(y, 0, 1)).offsetMin, zoned(tz, Date.UTC(y, 6, 1)).offsetMin);
  return zoned(tz, ms).offsetMin > std;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** UTC+8 / UTC−5 / UTC+5:30（减号用 −） */
export function utcText(offsetMin: number): string {
  const sign = offsetMin < 0 ? "−" : "+";
  const a = Math.abs(offsetMin);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${pad(a % 60)}` : ""}`;
}
/** 和北京的时差：+1 小时 / −13 小时 / −2.5 小时 / 同一时间 */
export function diffText(diffMin: number): string {
  if (diffMin === 0) return "同一时间";
  const h = Math.abs(diffMin) / 60;
  return `${diffMin < 0 ? "−" : "+"}${Number.isInteger(h) ? h : h.toFixed(1)} 小时`;
}

export type WorkHours = { start: number; end: number };
export const DEFAULT_WORK: WorkHours = { start: 9, end: 18 };

export type Status = { text: string; tone: "base" | "work" | "off" | "night" | "early" };

const isWeekday = (wd: number) => wd >= 1 && wd <= 5;

/** 到下一次开门还有几分钟（周一到周五 start 点开门） */
export function minutesToOpen(z: Pick<Zoned, "hh" | "mm" | "wd">, work: WorkHours): number {
  const now = z.hh * 60 + z.mm;
  for (let d = 0; d <= 7; d++) {
    const wd = (z.wd + d) % 7;
    if (!isWeekday(wd)) continue;
    if (d === 0 && now >= work.start * 60) continue;
    return d * 1440 + work.start * 60 - now;
  }
  return 0;
}

export function cityStatus(z: Zoned, opt: { base?: boolean; warehouse?: boolean; work?: WorkHours }): Status {
  const work = opt.work ?? DEFAULT_WORK;
  if (opt.base) return { text: "本地", tone: "base" };
  const inWork = isWeekday(z.wd) && z.hh >= work.start && z.hh < work.end;
  if (opt.warehouse) {
    if (inWork) return { text: "仓库工作时间", tone: "work" };
    const m = minutesToOpen(z, work);
    const h = Math.floor(m / 60);
    return { text: `仓库已下班 · ${h ? `${h} 小时 ` : ""}${m % 60} 分后开门`, tone: "off" };
  }
  if (inWork) return { text: "工作时间", tone: "work" };
  if (z.hh >= 23 || z.hh < 6) return { text: "深夜", tone: "night" };
  if (!isWeekday(z.wd)) return { text: "周末", tone: "off" };
  if (z.hh < work.start) return { text: "还没上班", tone: "early" };
  return { text: "已下班", tone: "off" };
}

export type CityRow = {
  city: City;
  time: string;
  date: string;
  /** 和北京比：-1 前一天、1 后一天、0 同一天 */
  dayRel: -1 | 0 | 1;
  zone: string;
  dst: boolean;
  diff: string;
  day: boolean;
  status: Status;
  base: boolean;
  notes: string[];
  auto: boolean;
};

export function cityRow(city: City, ms: number, opt: { work?: WorkHours; notes?: string[]; warehouse?: boolean; auto?: boolean } = {}): CityRow {
  const z = zoned(city.tz, ms);
  const bj = zoned("Asia/Shanghai", ms);
  const rel = Date.UTC(z.y, z.mo - 1, z.d) - Date.UTC(bj.y, bj.mo - 1, bj.d);
  const base = city.id === BASE_CITY;
  const notes = opt.notes?.length ? opt.notes : city.note ? [city.note] : [];
  return {
    city,
    time: `${pad(z.hh)}:${pad(z.mm)}`,
    date: `${pad(z.mo)}-${pad(z.d)} ${WEEK[z.wd]}`,
    dayRel: rel < 0 ? -1 : rel > 0 ? 1 : 0,
    zone: utcText(z.offsetMin),
    dst: isDst(city.tz, ms),
    diff: base ? "基准" : diffText(z.offsetMin - bj.offsetMin),
    day: z.hh >= 6 && z.hh < 18,
    status: cityStatus(z, { base, warehouse: opt.warehouse ?? city.warehouse, work: opt.work }),
    base,
    notes,
    auto: Boolean(opt.auto),
  };
}

/** 顶栏按钮：「北京 10:20 周一」 */
export function chipText(city: City, ms: number): string {
  const z = zoned(city.tz, ms);
  return `${city.name} ${pad(z.hh)}:${pad(z.mm)} ${WEEK[z.wd]}`;
}

/** 「以北京时间 12-14 周一 10:20 为基准」 */
export function baseText(ms: number): string {
  const z = zoned("Asia/Shanghai", ms);
  return `以北京时间 ${pad(z.mo)}-${pad(z.d)} ${WEEK[z.wd]} ${pad(z.hh)}:${pad(z.mm)} 为基准`;
}

// ── 和包裹关联的城市（转运仓、发货地） ─────────────────────────────────

const COUNTRY_CITY: Record<string, string> = {
  日本: "tokyo",
  英国: "london",
  德国: "frankfurt",
  法国: "paris",
  韩国: "seoul",
  澳大利亚: "sydney",
  澳洲: "sydney",
  中国香港: "hongkong",
  香港: "hongkong",
  中国台湾: "taipei",
  台湾: "taipei",
  新加坡: "singapore",
  加拿大: "toronto",
};

/** 平台名里的国家 → 发货地城市（美国分好几个时区，不猜） */
const PLATFORM_COUNTRY: [RegExp, string][] = [
  [/日本|日亚|乐天|煤炉|mercari|yahoo/i, "日本"],
  [/英国|英亚|\buk\b/i, "英国"],
  [/德国|德亚/, "德国"],
  [/法国|法亚/, "法国"],
  [/韩国|韩亚|coupang/i, "韩国"],
  [/澳大利亚|澳洲|澳亚/, "澳大利亚"],
  [/香港/, "香港"],
  [/台湾/, "台湾"],
  [/加拿大|加亚/, "加拿大"],
];

export type WarehouseLike = { name: string; city: string; country: string; active: boolean };

function matchCity(text: string): City | undefined {
  const t = text.trim().toLowerCase();
  if (!t) return undefined;
  return CITIES.find((c) => c.aliases.some((a) => t.includes(a.toLowerCase())));
}

/** 城市 id → 关联说明（「转运仓 Demo 美国仓」「日本发货地」）和是不是仓库所在地 */
export function associations(warehouses: WarehouseLike[], platforms: string[]): Map<string, { notes: string[]; warehouse: boolean }> {
  const out = new Map<string, { notes: string[]; warehouse: boolean }>();
  const add = (id: string, note: string, warehouse: boolean) => {
    const cur = out.get(id) ?? { notes: [], warehouse: false };
    if (!cur.notes.includes(note)) cur.notes.push(note);
    cur.warehouse ||= warehouse;
    out.set(id, cur);
  };
  for (const w of warehouses) {
    if (!w.active) continue;
    const c = matchCity(w.city) ?? (COUNTRY_CITY[w.country] ? cityById(COUNTRY_CITY[w.country]!) : undefined);
    if (c && c.id !== BASE_CITY) add(c.id, `${w.name}`, true);
  }
  for (const p of new Set(platforms)) {
    const hit = PLATFORM_COUNTRY.find(([re]) => re.test(p));
    const id = hit ? COUNTRY_CITY[hit[1]] : undefined;
    if (id) add(id, `${hit![1]}发货地`, false);
  }
  return out;
}

// ── 设置（浏览器本地） ─────────────────────────────────────────────────

export type ClockPrefs = { cities: string[]; pinned: string; removed: string[]; work: WorkHours; auto: boolean };
const KEY = "wuliu-world-clock";
export const DEFAULT_PREFS: ClockPrefs = { cities: DEFAULT_CITIES, pinned: BASE_CITY, removed: [], work: DEFAULT_WORK, auto: true };

export function normalizePrefs(v: unknown): ClockPrefs {
  const o = (v && typeof v === "object" ? v : {}) as Partial<ClockPrefs>;
  const ids = (a: unknown) => (Array.isArray(a) ? [...new Set(a.filter((x): x is string => typeof x === "string" && Boolean(cityById(x))))] : null);
  const cities = ids(o.cities) ?? DEFAULT_CITIES;
  if (!cities.includes(BASE_CITY)) cities.unshift(BASE_CITY);
  const start = Number(o.work?.start);
  const end = Number(o.work?.end);
  const work = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= 24 && start < end ? { start, end } : DEFAULT_WORK;
  const pinned = typeof o.pinned === "string" && cityById(o.pinned) ? o.pinned : BASE_CITY;
  return { cities, pinned, removed: ids(o.removed) ?? [], work, auto: o.auto !== false };
}

export function loadPrefs(): ClockPrefs {
  try {
    return normalizePrefs(JSON.parse(localStorage.getItem(KEY) || "null"));
  } catch {
    return DEFAULT_PREFS;
  }
}
export function savePrefs(p: ClockPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* 存不下就算了 */
  }
}

/** 面板里要显示的城市：自己的列表 + 自动加入的（没删过的） */
export function visibleCities(p: ClockPrefs, assoc: Map<string, unknown>): { id: string; auto: boolean }[] {
  const out = p.cities.map((id) => ({ id, auto: false }));
  if (p.auto) for (const id of assoc.keys()) if (!p.cities.includes(id) && !p.removed.includes(id)) out.push({ id, auto: true });
  return out;
}

/** 删除：基准城市不能删；自动加入的记进 removed，以后不再自动加 */
export function removeCity(p: ClockPrefs, id: string): ClockPrefs {
  if (id === BASE_CITY) return p;
  return {
    ...p,
    cities: p.cities.filter((x) => x !== id),
    removed: p.removed.includes(id) ? p.removed : [...p.removed, id],
    pinned: p.pinned === id ? BASE_CITY : p.pinned,
  };
}

export function addCity(p: ClockPrefs, id: string): ClockPrefs {
  if (!cityById(id) || p.cities.includes(id)) return p;
  return { ...p, cities: [...p.cities, id], removed: p.removed.filter((x) => x !== id) };
}

/** 拖动排序：把 from 放到 to 的位置（显示列表的顺序，自动加入的拖动后变成自己的） */
export function moveCity(p: ClockPrefs, shown: string[], from: string, to: string): ClockPrefs {
  const list = shown.filter((x) => x !== from);
  const i = list.indexOf(to);
  if (i < 0 || from === to) return p;
  const fromIdx = shown.indexOf(from);
  const toIdx = shown.indexOf(to);
  list.splice(fromIdx < toIdx ? i + 1 : i, 0, from);
  return { ...p, cities: list };
}
