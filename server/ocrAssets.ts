/**
 * v2.33.0 截图识别（本机识别，不联网）用到的文件：tesseract.js 的 worker、识别程序（wasm）
 * 和中文简体 / 日文 / 英文的识别数据。全部从 node_modules 拷进构建结果的 /ocr/<版本>/，
 * 由看板自己提供；浏览器里识别时不会去连 jsdelivr 等外网地址（src/lib/ocr.ts 把三个路径都指到这里）。
 *
 * 路径里带 tesseract.js 的版本号：这些文件不带哈希、缓存一年，升级后换目录，不会读到旧文件。
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

/** 浏览器里用的前缀，例如 /ocr/7.0.0 */
export const OCR_VERSION: string = (require("tesseract.js/package.json") as { version: string }).version;
export const OCR_BASE = `/ocr/${OCR_VERSION}`;
export const OCR_LANGS = ["chi_sim", "jpn", "eng"] as const;

/** 识别程序：浏览器支持哪种就取哪一个（只用 LSTM，三选一，只下载其中一个）。 */
const CORE_FILES = [
  "tesseract-core-relaxedsimd-lstm.wasm.js",
  "tesseract-core-simd-lstm.wasm.js",
  "tesseract-core-lstm.wasm.js",
];

/** 构建后的相对路径（不带开头的 /）→ 本机文件 */
export function ocrAssetFiles(): { path: string; file: string }[] {
  const pkgDir = (name: string) => dirname(require.resolve(`${name}/package.json`));
  const out: { path: string; file: string }[] = [
    { path: `${OCR_BASE.slice(1)}/worker.min.js`, file: join(pkgDir("tesseract.js"), "dist", "worker.min.js") },
  ];
  for (const f of CORE_FILES) out.push({ path: `${OCR_BASE.slice(1)}/core/${f}`, file: join(pkgDir("tesseract.js-core"), f) });
  for (const lang of OCR_LANGS) {
    out.push({
      path: `${OCR_BASE.slice(1)}/lang/${lang}.traineddata.gz`,
      file: join(pkgDir(`@tesseract.js-data/${lang}`), "4.0.0_best_int", `${lang}.traineddata.gz`),
    });
  }
  return out;
}
