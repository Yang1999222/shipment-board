/**
 * 谁来算地球那层的像素：平时交给后台线程（globe.worker.ts）；浏览器不支持、线程出错时退回页面自己算，样子一样。
 * 同一时间只算一张，后要的排在后面。
 */
import { paintShot, shotSize, type GlobeShot } from "../domain/globePixels.ts";
import type { GlobeJob, GlobeReply } from "./globe.worker.ts";
import GlobeWorker from "./globe.worker.ts?worker&inline";

const EARTH_URL = `${import.meta.env.BASE_URL}earth-blue-marble-1024.jpg`;

/** 卫星底图，放大镜从上面裁一块 */
export type EarthPicture = { image: CanvasImageSource; w: number; h: number };
export type GlobePainter = { earth: EarthPicture; paint: (shot: GlobeShot) => Promise<ImageData> };

/** 页面自己算 */
async function onPage(): Promise<GlobePainter> {
  const img = new Image();
  img.src = EARTH_URL;
  await img.decode().catch(() => Promise.reject(new Error("卫星底图读不出来")));
  const c = document.createElement("canvas");
  const w = (c.width = img.naturalWidth);
  const h = (c.height = img.naturalHeight);
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("canvas 不可用");
  g.drawImage(img, 0, 0);
  const tex = { data: g.getImageData(0, 0, w, h).data, w, h };
  return {
    earth: { image: c, w, h },
    paint: async (shot) => {
      const { bw, bh } = shotSize(shot);
      const out = new ImageData(bw, bh);
      paintShot(shot, tex, out.data);
      return out;
    },
  };
}

async function inBackground(): Promise<GlobePainter> {
  const res = await fetch(EARTH_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const file = await res.blob();
  const worker = new GlobeWorker();
  const ask = (job: GlobeJob, transfer: Transferable[] = []) =>
    new Promise<GlobeReply>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<GlobeReply>) => ("failed" in e.data ? reject(new Error(e.data.failed)) : resolve(e.data));
      worker.onerror = () => reject(new Error("后台线程出错"));
      worker.postMessage(job, transfer);
    });
  const first = await ask({ picture: file }).catch((e) => {
    worker.terminate();
    throw e;
  });
  const image = (first as { picture: ImageBitmap }).picture;
  let last: ImageData | null = null;
  let instead: Promise<GlobePainter> | null = null;
  const paint = async (shot: GlobeShot) => {
    if (instead) return (await instead).paint(shot);
    try {
      const spare = last?.data.buffer ?? null;
      last = null;
      const { pixels } = (await ask({ shot, spare }, spare ? [spare] : [])) as { pixels: ArrayBuffer };
      const { bw, bh } = shotSize(shot);
      return (last = new ImageData(new Uint8ClampedArray(pixels), bw, bh));
    } catch {
      worker.terminate();
      return (await (instead ??= onPage())).paint(shot);
    }
  };
  let turn: Promise<unknown> = Promise.resolve();
  return {
    earth: { image, w: image.width, h: image.height },
    paint: (shot) => {
      const mine = turn.then(() => paint(shot));
      turn = mine.catch(() => undefined);
      return mine;
    },
  };
}

let ready: Promise<GlobePainter> | null = null;
/** 底图读好才算好；读过一次就留着，再打开不用重来。底图读不出来会报错，下次再试。 */
export function globePainter(): Promise<GlobePainter> {
  ready ??= inBackground()
    .catch(onPage)
    .catch((e) => {
      ready = null;
      throw e;
    });
  return ready;
}
