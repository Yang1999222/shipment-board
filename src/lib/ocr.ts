/**
 * v2.33.0 截图识别：在这台电脑的浏览器里用 tesseract.js 识别（不联网）。
 *
 * 识别程序和中文简体 / 日文 / 英文识别数据都由看板自己提供（server/ocrAssets.ts → /ocr/<版本>/），
 * 这里把 workerPath / corePath / langPath 三个都指过去；tesseract.js 默认会去外网 CDN 下载，
 * 一个没设就会连外网。识别数据第一次用时下载一次（约 7 MB），之后存在浏览器里（IndexedDB）。
 *
 * 第一次识别要加载约 10 MB，之后同一页面里复用同一个 worker。
 */
import type { OcrLine } from "./ocrFields.ts";

declare const __OCR_BASE__: string | undefined;

export type OcrProgress = { stage: "load" | "recognize"; progress: number };
export type OcrResult = { lines: OcrLine[]; text: string; width: number; height: number; ms: number };

const LANGS = "chi_sim+jpn+eng";
/** 截图里的字一般很小，放大到这个长边再识别会准很多。 */
const TARGET_EDGE = 2400;

type TessWorker = {
  recognize: (img: HTMLCanvasElement, opts?: object, out?: object) => Promise<{ data: TessPage }>;
  terminate: () => Promise<unknown>;
};
type TessBox = { x0: number; y0: number; x1: number; y1: number };
type TessPage = {
  text: string;
  blocks: { paragraphs: { lines: { text: string; confidence: number; bbox: TessBox }[] }[] }[] | null;
};

let workerPromise: Promise<TessWorker> | null = null;
let onProgress: ((p: OcrProgress) => void) | null = null;

export function ocrBase(): string {
  return typeof __OCR_BASE__ === "string" ? __OCR_BASE__ : "/ocr/dev";
}

function getWorker(): Promise<TessWorker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker, OEM } = await import("tesseract.js");
      const base = new URL(ocrBase(), window.location.origin).href.replace(/\/$/, "");
      const w = await createWorker(LANGS, OEM.LSTM_ONLY, {
        workerPath: `${base}/worker.min.js`,
        corePath: `${base}/core`,
        langPath: `${base}/lang`,
        gzip: true,
        workerBlobURL: false,
        logger: (m: { status: string; progress: number }) => {
          const stage = m.status === "recognizing text" ? "recognize" : "load";
          onProgress?.({ stage, progress: Number(m.progress) || 0 });
        },
      });
      return w as unknown as TessWorker;
    })();
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

/** 解码 + 放大到适合识别的大小（只用于识别，不保存）。 */
async function toCanvas(file: Blob): Promise<{ canvas: HTMLCanvasElement; width: number; height: number; scale: number }> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error("这张图片打不开（如果是 HEIC，请先在手机上导出为 JPG）");
  }
  const long = Math.max(bmp.width, bmp.height);
  const scale = long < TARGET_EDGE ? Math.min(3, TARGET_EDGE / long) : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const out = { canvas, width: bmp.width, height: bmp.height, scale };
  bmp.close();
  return out;
}

/** 识别一张截图：返回每一行的文字、可信度和位置（按原图像素）。 */
export async function recognizeImage(file: Blob, progress?: (p: OcrProgress) => void): Promise<OcrResult> {
  const t0 = performance.now();
  onProgress = progress ?? null;
  try {
    const { canvas, width, height, scale } = await toCanvas(file);
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
    const lines: OcrLine[] = [];
    for (const b of data.blocks ?? []) {
      for (const p of b.paragraphs) {
        for (const l of p.lines) {
          if (!l.text.trim()) continue;
          lines.push({
            text: l.text.replace(/\n$/, ""),
            conf: l.confidence,
            box: { x: l.bbox.x0 / scale, y: l.bbox.y0 / scale, w: (l.bbox.x1 - l.bbox.x0) / scale, h: (l.bbox.y1 - l.bbox.y0) / scale },
          });
        }
      }
    }
    return { lines, text: data.text, width, height, ms: performance.now() - t0 };
  } finally {
    onProgress = null;
  }
}
