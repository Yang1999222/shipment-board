/** 同一段字反复归一（几千单只有几个平台、几个承运商）：算过的记住。只给结果只看这段字的函数用。 */
export function memoText<R>(fn: (text: string) => R, max = 20_000): (text: string) => R {
  const seen = new Map<string, R>();
  return (text) => {
    if (seen.has(text)) return seen.get(text)!;
    if (seen.size >= max) seen.clear();
    const out = fn(text);
    seen.set(text, out);
    return out;
  };
}
