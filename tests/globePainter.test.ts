/** 地球的像素交给谁算：后台线程一次一张；线程坏了退回页面自己算；底图读不出来要报错，下次能再试。 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shotSize, type GlobeShot } from "../src/domain/globePixels.ts";
import type { GlobeJob } from "../src/lib/globe.worker.ts";

const w = vi.hoisted(() => ({ made: 0, ended: 0, jobs: [] as unknown[], broken: false, now: 0, most: 0 }));
vi.mock("../src/lib/globe.worker.ts?worker&inline", () => ({
  default: class {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor() {
      w.made++;
    }
    terminate() {
      w.ended++;
    }
    postMessage(job: GlobeJob) {
      w.jobs.push(job);
      w.most = Math.max(w.most, ++w.now);
      setTimeout(() => {
        w.now--;
        if ("picture" in job) return this.onmessage?.({ data: { picture: { width: 8, height: 4 } } });
        if (w.broken) return this.onmessage?.({ data: { failed: "坏了" } });
        const { bw, bh } = shotSize(job.shot);
        const pixels = new Uint8Array(bw * bh * 4).fill(job.shot.cam.lon);
        this.onmessage?.({ data: { pixels: pixels.buffer } });
      }, 2);
    }
  },
}));

const shot = (lon: number): GlobeShot => ({ cam: { lat: 0, lon, zoom: 1 }, w: 20, h: 10, at: 0, drift: -1 });
let picture = true;
async function fresh() {
  vi.resetModules();
  return (await import("../src/lib/globePainter.ts")).globePainter;
}

beforeEach(() => {
  Object.assign(w, { made: 0, ended: 0, jobs: [], broken: false, now: 0, most: 0 });
  picture = true;
  vi.stubGlobal("fetch", async () => new Response(picture ? "jpg" : null, { status: picture ? 200 : 404 }));
  vi.stubGlobal(
    "ImageData",
    class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
        [this.data, this.width, this.height] = typeof a === "number" ? [new Uint8ClampedArray(a * b * 4), a, b] : [a, b, c!];
      }
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 8;
      naturalHeight = 4;
      decode = () => (picture ? Promise.resolve() : Promise.reject(new Error("404")));
    },
  );
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(8 * 4 * 4).fill(200) }) }) }),
  });
});

describe("globePainter", () => {
  it("只开一个后台线程，同时要两张也一张一张算，各是各的", async () => {
    const globePainter = await fresh();
    const [a, b] = await Promise.all([globePainter(), globePainter()]);
    expect(a).toBe(b);
    const [one, two] = await Promise.all([a.paint(shot(11)), b.paint(shot(22))]);
    expect([one.width, one.height, two.data[0]]).toEqual([20, 10, 22]);
    expect([w.made, w.most, w.jobs.length]).toEqual([1, 1, 3]);
    expect(a.earth).toMatchObject({ w: 8, h: 4 });
  });

  it("用过的内存还给线程接着用", async () => {
    const p = await (await fresh())();
    const { data } = await p.paint(shot(1));
    await p.paint(shot(2));
    expect((w.jobs[2] as { spare: ArrayBuffer }).spare).toBe(data.buffer);
  });

  it("线程算到一半坏了，页面接着算，后面不再找它", async () => {
    const p = await (await fresh())();
    w.broken = true;
    const img = await p.paint(shot(0));
    expect(img.data[(5 * 20 + 10) * 4 + 3]).toBe(255);
    await p.paint(shot(5));
    expect([w.jobs.length, w.ended]).toEqual([2, 1]);
  });

  it("底图读不出来说清楚；下次再开重新读", async () => {
    const globePainter = await fresh();
    picture = false;
    await expect(globePainter()).rejects.toThrow("卫星底图读不出来");
    picture = true;
    expect((await globePainter()).earth.w).toBe(8);
  });
});
