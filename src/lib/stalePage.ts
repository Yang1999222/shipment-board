import { useEffect, useState } from "react";

/**
 * v3.18.0 看板升级后，早就开着的页面还是旧的：样式、按钮都停在升级前，人又看不出来。
 * 服务端给的首页里写着主程序的文件名，每次构建不一样；和这个页面自己的对不上，就是旧页面。
 */
export function entryOf(html: string): string | null {
  return /<script[^>]*\ssrc="(\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? null;
}

/** 看板没开、正在重启、开发时没有构建：说不准的都不算旧。 */
export async function pageIsStale(mine: string | null, get: typeof fetch = fetch): Promise<boolean> {
  if (!mine) return false;
  try {
    const res = await get("/", { cache: "no-store" });
    const now = res.ok ? entryOf(await res.text()) : null;
    return now !== null && now !== mine;
  } catch {
    return false;
  }
}

const EVERY_MS = 10 * 60_000;
const AT_LEAST_MS = 20_000;

/** 回到这个页面时看一眼；一直开着的十分钟看一次。 */
export function useStalePage(): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (stale) return;
    const mine = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute("src") ?? null;
    let last = 0;
    let gone = false;
    const look = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < AT_LEAST_MS) return;
      last = Date.now();
      void pageIsStale(mine).then((yes) => yes && !gone && setStale(true));
    };
    const timer = window.setInterval(look, EVERY_MS);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [stale]);
  return stale;
}
