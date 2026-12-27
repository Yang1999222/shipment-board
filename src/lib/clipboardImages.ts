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
 *
 * PDF（v3.10.0）要写明 `{ pdf: true }` 才收：只有图片卡片和添加窗口能放 PDF，识图、新增订单不收。
 */
import { isPdfFile } from "./imagesApi.ts";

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

const ALLOWED_DATA_IMAGE_MIME = /^image\/(png|jpeg|jpg|webp|gif)$/i;

function isHtmlWs(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f";
}

/** text/html 里所有 <img> 的 src（按出现顺序，去重，O(n) 扫描）。 */
export function imgSources(html: string): string[] {
  const out: string[] = [];
  const lower = html.toLowerCase();
  const len = html.length;
  let i = 0;
  while (i < len) {
    const tagStart = lower.indexOf("<img", i);
    if (tagStart < 0) break;
    let p = tagStart + 4;
    if (p >= len) break;
    const boundary = html[p]!;
    if (!isHtmlWs(boundary) && boundary !== "/" && boundary !== ">") {
      i = p;
      continue;
    }
    let foundSrc = false;
    let closed = false;
    while (p < len) {
      while (p < len && (isHtmlWs(html[p]!) || html[p] === "/")) p++;
      if (p >= len) break;
      if (html[p] === ">") {
        closed = true;
        p++;
        break;
      }
      const nameStart = p;
      while (p < len && html[p] !== "=" && html[p] !== ">" && html[p] !== "/" && !isHtmlWs(html[p]!)) {
        p++;
      }
      if (p === nameStart) {
        p++;
        continue;
      }
      const attrName = lower.slice(nameStart, p);
      while (p < len && isHtmlWs(html[p]!)) p++;
      let attrVal = "";
      if (p < len && html[p] === "=") {
        p++;
        while (p < len && isHtmlWs(html[p]!)) p++;
        if (p < len && (html[p] === '"' || html[p] === "'")) {
          const q = html[p]!;
          p++;
          const valStart = p;
          const valEnd = html.indexOf(q, p);
          if (valEnd < 0) {
            p = len;
            break;
          }
          attrVal = html.slice(valStart, valEnd);
          p = valEnd + 1;
        } else {
          const valStart = p;
          while (p < len && html[p] !== ">" && !isHtmlWs(html[p]!)) p++;
          attrVal = html.slice(valStart, p);
        }
      }
      if (!foundSrc && attrName === "src") {
        foundSrc = true;
        const src = attrVal.replace(/&amp;/g, "&").trim();
        if (src && !out.includes(src)) out.push(src);
      }
    }
    i = closed ? p : len;
  }
  return out;
}

/** Office / Excel / WPS 复制的表格内容。 */
export function looksLikeOfficeTable(html: string): boolean {
  return /urn:schemas-microsoft-com:office|(?<!<meta[^>]*?)<meta[^>]+(Excel|Microsoft|WPS)|ProgId|<table\b/i.test(html);
}

/** 文字里的 http(s) 链接（一行一个，或空格隔开）。 */
export function linksIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'，。]+/gi)) {
    const u = m[0].replace(/(?<![),.;!?）])[),.;!?）]+$/, "");
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/** data:image/png;base64,... → File；仅允许 png/jpeg/jpg/webp/gif，解不开或不支持返回 null。 */
export function dataUrlToFile(src: string, name: string): File | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
  if (!m) return null;
  const mime = m[1]!.toLowerCase();
  if (!ALLOWED_DATA_IMAGE_MIME.test(mime)) return null;
  try {
    const bin = atob(m[2]!.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const rawExt = mime.split("/")[1]!;
    const ext = rawExt === "jpeg" ? "jpg" : rawExt;
    const normalizedMime = mime === "image/jpg" ? "image/jpeg" : mime;
    return new File([bytes], `${name}.${ext}`, { type: normalizedMime });
  } catch {
    return null;
  }
}

/** 从一次粘贴 / 拖放里取出图片文件和要下载的链接；`pdf` 打开时也收 PDF 文件。 */
export function extractImages(dt: TransferLike | null | undefined, opts: { pdf?: boolean } = {}): ClipboardImages {
  const empty: ClipboardImages = { files: [], urls: [], ignoredOfficeImage: false };
  if (!dt) return empty;
  const html = safeGet(dt, "text/html");
  const plain = safeGet(dt, "text/plain");

  const wanted = (f: File) => IMAGE_TYPE.test(f.type) || (opts.pdf === true && isPdfFile(f));
  const files: File[] = [];
  const seen = new Set<File>();
  for (const it of Array.from(dt.items || [])) {
    if (it.kind !== "file" || (!opts.pdf && !IMAGE_TYPE.test(it.type))) continue;
    const f = it.getAsFile();
    if (f && (IMAGE_TYPE.test(it.type) || wanted(f)) && !seen.has(f)) {
      seen.add(f);
      files.push(f);
    }
  }
  if (!files.length) {
    for (const f of Array.from(dt.files || [])) if (wanted(f) && !seen.has(f)) files.push(f);
  }

  // 复制 Excel 单元格：带了一张单元格截图，不要。
  if (files.length && !files.some(isPdfFile) && html && plain.trim() && looksLikeOfficeTable(html) && !imgSources(html).length) {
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
