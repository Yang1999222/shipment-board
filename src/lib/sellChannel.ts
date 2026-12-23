/** 卖出时默认选哪个渠道：几件都挂在同一处就是它；挂了几处就从里面挑，没写的从全部里挑，优先上次用的。 */
export function defaultChannel<C extends { id: string }>(usable: C[], units: { channelIds: string[] }[], last: string): C | undefined {
  const on = usable.filter((c) => units.length > 0 && units.every((u) => u.channelIds.includes(c.id)));
  const from = on.length ? on : usable;
  return from.find((c) => c.id === last) ?? from[0];
}

const LAST_CHANNEL = "wuliu.sell.channel";
export function lastChannel(): string {
  try {
    return window.localStorage.getItem(LAST_CHANNEL) ?? "";
  } catch {
    return "";
  }
}
export function rememberChannel(id: string) {
  try {
    window.localStorage.setItem(LAST_CHANNEL, id);
  } catch {
    /* 记不住就下次再选 */
  }
}
