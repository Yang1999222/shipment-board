/** 眼前有没有开着的对话框 / 抽屉。留在后台的页面里开着的不算（v3.4.0）。 */
export function dialogOpen(selector = "[role=dialog],[role=alertdialog]"): boolean {
  return [...document.querySelectorAll(selector)].some((el) => el.getClientRects().length > 0);
}
