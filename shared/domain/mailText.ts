/** 粘贴识别最远往后看 64 个字：空白不超过这么长的不动，看到的东西就和原来一样。 */
const BLANK_MAX = 64;
const LONG_BLANK = new RegExp(`\\s{${BLANK_MAX + 1},}`, "g");

/** 截短很长的空白（后面还有空行的留两个换行），别的一个字都不动。长文字也不慢。 */
export const calmText = (text: string): string =>
  text.replace(LONG_BLANK, (blank) => blank.slice(0, BLANK_MAX) + (blank.slice(BLANK_MAX).match(/\n/g) ?? []).slice(0, 2).join(""));

/** 标题最多看这么多字：正常的标题几十个字，再长的不是人写的。 */
const SUBJECT_MAX = 1000;
export const calmSubject = (subject: string | null | undefined): string => calmText(String(subject ?? "").slice(0, SUBJECT_MAX));
