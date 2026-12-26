/** 后台线程：读卫星底图、生成云层、算地球那层的像素。页面主线程只管贴图和画线，期间点别的不卡。 */
import { clouds, paintShot, shotSize, type EarthPixels, type GlobeShot } from "../domain/globePixels.ts";

export type GlobeJob = { picture: Blob } | { shot: GlobeShot; spare: ArrayBuffer | null };
export type GlobeReply = { picture: ImageBitmap } | { pixels: ArrayBuffer } | { failed: string };

let tex: EarthPixels | null = null;
const reply = (r: GlobeReply, transfer: Transferable[] = []) => self.postMessage(r, { transfer });

async function run(job: GlobeJob) {
  if ("picture" in job) {
    const picture = await createImageBitmap(job.picture);
    const { width: w, height: h } = picture;
    const g = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
    g.drawImage(picture, 0, 0);
    tex = { data: g.getImageData(0, 0, w, h).data, w, h };
    clouds();
    return reply({ picture }, [picture]);
  }
  const { bw, bh } = shotSize(job.shot);
  const size = bw * bh * 4;
  // 上一张用完的内存接着用，免得每张都新占一块
  const out = job.spare?.byteLength === size ? new Uint8ClampedArray(job.spare).fill(0) : new Uint8ClampedArray(size);
  paintShot(job.shot, tex!, out);
  reply({ pixels: out.buffer }, [out.buffer]);
}

self.onmessage = (e: MessageEvent<GlobeJob>) => {
  run(e.data).catch((err) => reply({ failed: String(err) }));
};
