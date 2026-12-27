/** 按钮下面弹出的面板往哪放：右边和按钮对齐；放不下就往里挪，不压到侧栏底下，也不出屏幕。返回相对按钮左边的距离。 */
export function popLeft(box: { left: number; right: number }, width: number, area: { left: number; right: number }, gap = 8): number {
  const max = area.right - gap - width;
  const min = area.left + gap;
  return Math.round(Math.max(min, Math.min(box.right - width, max)) - box.left);
}
