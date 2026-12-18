/**
 * 从剪贴板 / 拖放里取图片（v2.15.0）。做法参考 GitHub、Notion 这类编辑器：
 *
 * 1. 先拿文件：截图、浏览器「复制图片」都是 image/* 文件。
 * 2. 没有文件：读 text/html 里的 <img src>（网页上复制的图片常常只有这个）。
 *    data: 图片直接解码；http(s) 地址交给服务端下载。
 * 3. 还没有：text/uri-list、text/plain 里的 http(s) 链接（图片地址或商品页）。
 * 4. Office / Excel 复制单元格时剪贴板里会同时放一张「单元格截图」：
 *    这时 HTML 是表格、纯文本不为空，那张图不算（不然复制表格会贴出一张截图）。
 * 5. 同一张图粘两次：按内容的 SHA-256 去重。
 */

/** DataTransfer 里用得到的部分（测试里可以用普通对象）。 */
export type TransferLike = {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }> | null;
  types?: ArrayLike<string> | readonly string[] | null;
  getData(format: string): string;
};

export type ClipboardImages = { files: File[]; urls: string[]; ignoredOfficeImage: boolean };

const IMAGE_TYPE = /^image\/(png|jpe?g|webp|gif|bmp|avif|heic)$/i;
const MAX_URLS = 10;

/** text/html 里所有 <img> 的 src（按出现顺序，去重）。 */
export function imgSources(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const src = (m[2] ?? m[3] ?? m[4] ?? "").replace(/&amp;/g, "&").trim();
    if (src && !out.includes(src)) out.push(src);
  }
  return out;
}

/** Office / Excel / WPS 复制的表格内容。 */
export function looksLikeOfficeTable(html: string): boolean {
  return /urn:schemas-microsoft-com:office|<meta[^>]+(Excel|Microsoft|WPS)|ProgId|<table\b/i.test(html);
}

/** 文字里的 http(s) 链接（一行一个，或空格隔开）。 */
export function linksIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'，。]+/gi)) {
    const u = m[0].replace(/[),.;!?）]+$/, "");
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/** data:image/png;base64,... → File；不是图片或解不开返回 null。 */
export function dataUrlToFile(src: string, name: string): File | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
  if (!m) return null;
  try {
    const bin = atob(m[2]!.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ext = m[1]!.split("/")[1]!.replace("jpeg", "jpg").replace(/\+.*/, "");
    return new File([bytes], `${name}.${ext}`, { type: m[1]! });
  } catch {
    return null;
  }
}

/** 从一次粘贴 / 拖放里取出图片文件和要下载的链接。 */
export function extractImages(dt: TransferLike | null | undefined): ClipboardImages {
  const empty: ClipboardImages = { files: [], urls: [], ignoredOfficeImage: false };
  if (!dt) return empty;
  const html = safeGet(dt, "text/html");
  const plain = safeGet(dt, "text/plain");

  const files: File[] = [];
  const seen = new Set<File>();
  for (const it of Array.from(dt.items || [])) {
    if (it.kind !== "file" || !IMAGE_TYPE.test(it.type)) continue;
    const f = it.getAsFile();
    if (f && !seen.has(f)) {
      seen.add(f);
      files.push(f);
    }
  }
  if (!files.length) {
    for (const f of Array.from(dt.files || [])) if (IMAGE_TYPE.test(f.type) && !seen.has(f)) files.push(f);
  }

  // 复制 Excel 单元格：带了一张单元格截图，不要。
  if (files.length && html && plain.trim() && looksLikeOfficeTable(html) && !imgSources(html).length) {
    return { files: [], urls: [], ignoredOfficeImage: true };
  }
  if (files.length) return { files, urls: [], ignoredOfficeImage: false };

  const urls: string[] = [];
  const out: File[] = [];
  if (html) {
    imgSources(html).forEach((src, i) => {
      if (src.startsWith("data:")) {
        const f = dataUrlToFile(src, `粘贴的图片-${i + 1}`);
        if (f) out.push(f);
      } else if (/^https?:\/\//i.test(src)) urls.push(src);
    });
  }
  if (!out.length && !urls.length) {
    const list = safeGet(dt, "text/uri-list")
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith("#"));
    for (const u of [...list, ...linksIn(plain)]) if (/^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
  }
  return { files: out, urls: urls.slice(0, MAX_URLS), ignoredOfficeImage: false };
}

function safeGet(dt: TransferLike, type: string): string {
  try {
    return dt.getData(type) || "";
  } catch {
    return "";
  }
}

/** 内容的 SHA-256（十六进制），用来去重。 */
export async function fileHash(f: Blob): Promise<string> {
  const buf = await f.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 去掉内容相同的文件（和 known 里已有的也算重复）；返回留下的和每个的 hash。 */
export async function dedupeFiles(files: File[], known: Set<string>): Promise<{ file: File; hash: string }[]> {
  const out: { file: File; hash: string }[] = [];
  for (const file of files) {
    const hash = await fileHash(file);
    if (known.has(hash)) continue;
    known.add(hash);
    out.push({ file, hash });
  }
  return out;
}

/** 焦点在能打字的地方（输入框、文本框、可编辑区）：粘贴归它，不当贴图。 */
export function isEditableTarget(el: EventTarget | null): boolean {
  if (!el || typeof (el as HTMLElement).closest !== "function") return false;
  const h = el as HTMLElement;
  if (h.isContentEditable) return true;
  const tag = h.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = ((h as HTMLInputElement).type || "text").toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color"].includes(type);
  }
  return false;
}
