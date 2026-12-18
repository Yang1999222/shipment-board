/**
 * v2.30.0 拼音 / 首字母搜索：输入 jiangzao、jzej 也能找到「降噪耳机」。
 *
 * 拼音字典（pinyin-pro，约 300 KB）不放进首屏：第一次输入纯字母的搜索词时才加载，
 * 加载完通知订阅的组件重新算一次结果。每段文字的拼音只算一次（缓存）。
 * 多音字按上下文取最常见的读法（「重庆」chongqing、「银行」yinhang）。
 */
import { useEffect, useSyncExternalStore } from "react";

/** pinyin-pro 的 type: "all"：每个字一项，非汉字连在一起一项 */
type PinyinPart = { origin: string; pinyin: string; isZh: boolean };
type PinyinFn = (text: string, opts: Record<string, unknown>) => PinyinPart[];
let pinyinFn: PinyinFn | null = null;
let loading: Promise<void> | null = null;
let version = 0;
const listeners = new Set<() => void>();

const HAN = /[㐀-鿿]/;

/** 纯字母（可以有空格）、至少 2 个字母才按拼音找；带数字的是单号，不算。 */
export function isPinyinQuery(query: string): boolean {
  const q = query.replace(/\s+/g, "");
  return q.length >= 2 && /^[a-z]+$/i.test(q);
}

export function loadPinyin(): Promise<void> {
  if (pinyinFn) return Promise.resolve();
  loading ??= import("pinyin-pro")
    .then((m) => {
      pinyinFn = m.pinyin as unknown as PinyinFn;
      version++;
      for (const l of listeners) l();
    })
    .catch(() => {
      // 没加载上（离线、旧缓存）：拼音搜索不可用，下次再试
      loading = null;
    });
  return loading;
}

/** 测试用：直接给一个拼音函数。 */
export function setPinyinForTest(fn: PinyinFn | null) {
  pinyinFn = fn;
  keys.clear();
  version++;
}

export const pinyinReady = () => pinyinFn !== null;

/**
 * 组件里用：搜索词像拼音时去加载字典；返回一个版本号，字典加载好后会变，
 * 放进 useMemo 的依赖里，结果就会重新算。
 */
export function usePinyinVersion(query: string): number {
  // v2.36.0 几个词时，其中一个像拼音也要加载（「日本 jiangzao」）
  const want = isPinyinQuery(query) || query.trim().split(/\s+/).some(isPinyinQuery);
  useEffect(() => {
    if (want) void loadPinyin();
  }, [want]);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => version,
    () => version,
  );
}

const keys = new Map<string, { full: string; initials: string }>();
const MAX_CACHE = 20_000;

/** 「Acme 降噪耳机」→ full「acmejiangzaoerji」、initials「acmejzej」（汉字取首字母，其他原样小写、去掉空格符号） */
export function pinyinKeys(text: string): { full: string; initials: string } | null {
  if (!pinyinFn || !text || !HAN.test(text)) return null;
  let k = keys.get(text);
  if (k) return k;
  const parts = pinyinFn(text, { toneType: "none", type: "all", nonZh: "consecutive" });
  let full = "";
  let initials = "";
  for (const p of parts) {
    // 汉字：全拼 + 首字母；英文、数字：原样小写；空格符号去掉
    const clean = (p.isZh ? p.pinyin : p.origin).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!clean) continue;
    full += clean;
    initials += p.isZh ? clean[0] : clean;
  }
  k = { full, initials };
  if (keys.size >= MAX_CACHE) keys.clear();
  keys.set(text, k);
  return k;
}

/** 这些文字里有没有拼音或首字母对得上的（只看带汉字的）。 */
export function pinyinMatches(texts: (string | null | undefined)[], query: string): boolean {
  if (!pinyinFn || !isPinyinQuery(query)) return false;
  const q = query.replace(/\s+/g, "").toLowerCase();
  for (const t of texts) {
    const k = t ? pinyinKeys(t) : null;
    if (k && (k.full.includes(q) || k.initials.includes(q))) return true;
  }
  return false;
}
