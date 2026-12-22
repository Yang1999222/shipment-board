/**
 * Latency of the board's read endpoints (5 runs each, first run reported separately).
 *   API_BASE=http://127.0.0.1:43125 node scripts/perf/api-bench.mjs
 */
const B = process.env.API_BASE || "http://127.0.0.1:43125";
const ENDPOINTS = [
  "/api/health",
  "/api/orders",
  "/api/tasks?status=open",
  "/api/review-items?status=open",
  "/api/sync/status",
  "/api/mail/status",
  "/api/ops/health",
];
for (const ep of ENDPOINTS) {
  const times = [];
  let raw = 0;
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    const res = await fetch(B + ep, { headers: { "Accept-Encoding": "gzip" } });
    const body = await res.arrayBuffer();
    times.push(performance.now() - t);
    raw = body.byteLength;
  }
  const warm = times.slice(1);
  const avg = warm.reduce((a, b) => a + b, 0) / warm.length;
  console.log(
    `${ep.padEnd(32)} first ${String(Math.round(times[0])).padStart(6)} ms  warm avg ${String(Math.round(avg)).padStart(6)} ms  json ${String(Math.round(raw / 1024)).padStart(6)} KB`,
  );
}
