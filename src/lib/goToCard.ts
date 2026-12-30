/** 运单详情里「包裹和商品」那张卡片的标题 */
export const PARCELS_CARD = "detail-parcels-h";

/**
 * 打开运单详情后直接滚到某张卡片（传它标题的 id）。页面和卡片都是边读边长高的：
 * 等它出来，位置还在动就跟着滚，稳住了就停；人自己先滚了、按了键，就不再管。
 */
export function goToCard(id: string, waitMs = 8000): void {
  const until = Date.now() + waitMs;
  let last: number | null = null;
  let still = 0;
  const stop = () => {
    window.clearInterval(timer);
    for (const e of ["wheel", "touchstart", "keydown", "pointerdown"]) window.removeEventListener(e, stop);
  };
  const timer = window.setInterval(() => {
    const card = document.getElementById(id)?.closest<HTMLElement>("section, aside");
    if (Date.now() > until) return stop();
    if (!card) return;
    const top = Math.round(card.getBoundingClientRect().top + window.scrollY);
    if (top === last) {
      if (++still >= 8) stop();
      return;
    }
    last = top;
    still = 0;
    card.scrollIntoView({ block: "start" });
  }, 120);
  for (const e of ["wheel", "touchstart", "keydown", "pointerdown"]) window.addEventListener(e, stop, { passive: true });
}
