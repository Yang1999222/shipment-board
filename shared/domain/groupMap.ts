/** 按一个键分好组，组里保持原来的先后。逐个去整张表里找，几千单时很慢。 */
export function groupMap<T, K>(list: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const own = out.get(key);
    if (own) own.push(item);
    else out.set(key, [item]);
  }
  return out;
}
