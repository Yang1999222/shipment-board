/**
 * v3.4.1 取最新版本号。连 GitHub 时不时会断一下，断了隔 1、2 秒再试，最多 3 次；
 * 已经等了 30 秒的不再试。升级看板.bat 和「设置 → 版本更新」共用。
 */
export async function fetchTags(run, pauseMs = 1000) {
  const start = Date.now();
  for (let i = 1; ; i += 1) {
    const r = await run(["fetch", "--tags", "--quiet", "origin"]);
    if (r.ok || i >= 3 || Date.now() - start > 30_000) return r;
    await new Promise((done) => setTimeout(done, i * pauseMs));
  }
}
