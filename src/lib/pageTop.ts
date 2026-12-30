import { useLayoutEffect, useRef } from "react";

/**
 * 页头多高，记在外壳的 --page-top 里；贴在页头下面的勾选条照它停。
 * 页头会变高（窄屏上标签换行、多出一条提示），所以一直盯着，变了就重记。
 */
export function trackPageTop(shell: HTMLElement, head: HTMLElement): () => void {
  const put = () => shell.style.setProperty("--page-top", `${head.offsetHeight}px`);
  put();
  if (typeof ResizeObserver === "undefined") return () => {};
  const seen = new ResizeObserver(put);
  seen.observe(head);
  return () => seen.disconnect();
}

/** 返回的 ref 挂在外壳上；head 是外壳里面那个页头。 */
export function usePageTop(head: string) {
  const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = shell.current?.querySelector<HTMLElement>(head);
    return shell.current && el ? trackPageTop(shell.current, el) : undefined;
  }, [head]);
  return shell;
}
