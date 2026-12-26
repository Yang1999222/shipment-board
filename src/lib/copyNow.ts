/**
 * 点一下就跳到新标签页的地方用：马上复制，当场知道成没成。
 * navigator.clipboard 要等，页面一失去焦点就失败；用局域网地址（http）打开时也没有它。
 */
export function copyNow(text: string): boolean {
  const back = document.activeElement as HTMLElement | null;
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(box);
  box.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    /* 浏览器不让复制 */
  }
  box.remove();
  back?.focus?.({ preventScroll: true });
  return ok;
}
