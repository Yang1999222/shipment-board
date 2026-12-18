/** v2.33.0 截图识别不联网：识别程序和识别数据都由看板自己提供，浏览器端不会用 tesseract.js 默认的 CDN。 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OCR_BASE, OCR_LANGS, ocrAssetFiles } from "../server/ocrAssets.ts";

describe("截图识别 · 离线文件", () => {
  it("worker、三种识别程序、中日英识别数据都在，路径带版本号", () => {
    const files = ocrAssetFiles();
    expect(OCR_BASE).toMatch(/^\/ocr\/\d+\.\d+\.\d+$/);
    expect(files.map((f) => f.path.split("/").pop())).toEqual([
      "worker.min.js",
      "tesseract-core-relaxedsimd-lstm.wasm.js",
      "tesseract-core-simd-lstm.wasm.js",
      "tesseract-core-lstm.wasm.js",
      ...OCR_LANGS.map((l) => `${l}.traineddata.gz`),
    ]);
    for (const f of files) {
      expect(f.path.startsWith(OCR_BASE.slice(1) + "/")).toBe(true);
      expect(existsSync(f.file)).toBe(true);
      expect(statSync(f.file).size).toBeGreaterThan(50_000);
    }
  });

  it("浏览器端把 workerPath / corePath / langPath 都指到看板自己，不留 CDN 默认值", () => {
    const src = readFileSync(new URL("../src/lib/ocr.ts", import.meta.url), "utf8");
    for (const key of ["workerPath", "corePath", "langPath"]) expect(src).toMatch(new RegExp(`${key}: \`\\$\\{base\\}/`));
    expect(src).not.toMatch(/jsdelivr|unpkg|https:\/\//);
  });
});
