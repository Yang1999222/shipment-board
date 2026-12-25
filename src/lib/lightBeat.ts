/**
 * 状态灯的节拍：只有屏幕里（和边上一点）的灯在动，几百个一起动手机会卡；
 * 后滚进来的灯接着整页的节拍走，不各闪各的。
 */
/** 慢的 2.4 秒、快的 1 秒，12 秒正好都是整圈。 */
const LOOP_MS = 12_000;

function start(el: HTMLElement) {
  if (el.dataset.near != null) return;
  el.style.setProperty("--beat", `${-Math.round(performance.now() % LOOP_MS)}ms`);
  el.dataset.near = "";
}

let io: IntersectionObserver | null = null;

/** 开始看着这盏灯；返回「不看了」。 */
export function watchLight(el: HTMLElement): () => void {
  if (typeof IntersectionObserver === "undefined") {
    start(el);
    return () => {};
  }
  io ??= new IntersectionObserver(
    (list) => {
      for (const e of list) {
        const t = e.target as HTMLElement;
        if (e.isIntersecting) start(t);
        else delete t.dataset.near;
      }
    },
    { rootMargin: "80px" },
  );
  io.observe(el);
  return () => io?.unobserve(el);
}
