import { useEffect, useState } from "react";

/**
 * 会走的「现在」：每分钟更新一次。页面留在后台时停着，回到眼前马上补上（v3.4.0），
 * 不然「停更几小时」会停在第一次打开的时候。
 */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow((old) => (Date.now() - old > 1000 ? Date.now() : old));
    tick();
    const t = window.setInterval(tick, everyMs);
    return () => window.clearInterval(t);
  }, [everyMs]);
  return now;
}
