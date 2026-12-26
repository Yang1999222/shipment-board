/**
 * 状态灯的节拍：只有屏幕里（和边上一点）的灯在动，几百个一起动手机会卡；
 * 后滚进来的灯接着整页的节拍走，不各闪各的。
 */
/** 动画都从页面时间 0 算起：不管哪一刻滚进来、当时卡不卡，都落在同一拍上。先全部标好再改，样式只算一次。 */
function start(els: HTMLElement[]) {
  for (const el of els) el.dataset.near = "";
  for (const el of els) for (const a of el.getAnimations?.({ subtree: true }) ?? []) a.startTime = 0;
}

let io: IntersectionObserver | null = null;

/** 开始看着这盏灯；返回「不看了」。 */
export function watchLight(el: HTMLElement): () => void {
  if (typeof IntersectionObserver === "undefined") {
    start([el]);
    return () => {};
  }
  io ??= new IntersectionObserver(
    (list) => {
      for (const e of list) if (!e.isIntersecting) delete (e.target as HTMLElement).dataset.near;
      start(list.filter((e) => e.isIntersecting).map((e) => e.target as HTMLElement));
    },
    { rootMargin: "80px" },
  );
  io.observe(el);
  return () => io?.unobserve(el);
}
