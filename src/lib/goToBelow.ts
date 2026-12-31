/**
 * 左边列表、右边详情的页面，窄了以后详情在列表下面：点了一条，详情在屏幕外，看着像没反应。
 * 上下叠着时滚到详情开头；左右并排时不动。等新的一条画出来再量、再滚。
 */
export function goToBelow(list: Element | null, detail: Element | null): void {
  if (!list || !detail) return;
  requestAnimationFrame(() => {
    if (detail.getBoundingClientRect().top >= list.getBoundingClientRect().bottom) detail.scrollIntoView({ block: "start" });
  });
}
