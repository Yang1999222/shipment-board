/**
 * v3.9.1 服务端打包：把 server/ 和它用到的一千多个小文件合成一个 dist-ssr/server.mjs。
 *
 * 为什么：每天第一次打开看板时系统还没有缓存，机械硬盘要一个个去找这些小文件，光加载代码
 * 就要二十来秒；合成一个以后不到一秒。启动器（scripts/launch.mjs）发现它过期就重新打包，
 * 打包不成就照旧用 tsx 直接跑源码，不会因此打不开。
 *
 * 放在 dist-ssr/：.gitignore 一直忽略这个名字，退回旧版本时不会被当成「有改过的文件」。
 * 不能放 dist/：那里的文件会当网页发出去。
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

/** 打包方法变了就加 1，旧的包自动作废。 */
const FORMAT = 1;
/** 留在 node_modules 里的：PGlite 要从自己的文件夹里读 wasm。 */
const EXTERNAL = ["@electric-sql/pglite"];
/** 除了源码，这几个变了也要重新打包。 */
const ALSO = ["package.json", "package-lock.json", "scripts/lib/serverBundle.mjs"];

export function bundleFiles(root, dir = "dist-ssr") {
  return { js: join(root, dir, "server.mjs"), info: join(root, dir, "server.json") };
}

/** 改过的时间和大小：两样都没变才算没改（比「谁更新」可靠，换回旧文件也认得出）。 */
function stamp(path) {
  const st = statSync(path);
  return `${Math.round(st.mtimeMs)}:${st.size}`;
}

const packageVersion = (root, name) => JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version;

/** 打包好的服务端能不能直接用：打包时用到的文件一个都没变，PGlite 也还是那个版本。 */
export function serverBundleReady(root, dir) {
  try {
    const { js, info } = bundleFiles(root, dir);
    const made = JSON.parse(readFileSync(info, "utf8"));
    if (made.format !== FORMAT || stamp(js) !== made.js) return false;
    if (EXTERNAL.some((n) => packageVersion(root, n) !== made.external[n])) return false;
    return Object.entries(made.inputs).every(([path, was]) => stamp(join(root, path)) === was);
  } catch {
    return false;
  }
}

/**
 * 重新打包。先写成临时文件、真的加载一遍没问题才换上去；不成就抛错，旧的包也删掉。
 * 返回 { files, bytes, ms }。
 */
export async function buildServerBundle(root, dir) {
  const t0 = Date.now();
  const { js, info } = bundleFiles(root, dir);
  const tmp = `${js}.${process.pid}.mjs`;
  mkdirSync(dirname(js), { recursive: true });
  rmSync(info, { force: true });
  // esbuild 按系统装；从项目里找，不写死路径
  const { build } = createRequire(join(root, "package.json"))("esbuild");
  /** 源码里用 import.meta.url 找数据文件夹、项目文件夹：合成一个文件以后也要指回原来的位置。 */
  const keepUrls = {
    name: "keep-import-meta-url",
    setup(b) {
      b.onLoad({ filter: /\.(ts|mjs)$/ }, (args) => {
        if (args.path.includes("node_modules")) return undefined;
        const source = readFileSync(args.path, "utf8");
        if (!source.includes("import.meta.url")) return undefined;
        const from = relative(dirname(js), args.path).replaceAll("\\", "/");
        return {
          contents: source.replaceAll("import.meta.url", `new URL(${JSON.stringify(from)}, __bundleUrl).href`),
          loader: args.path.endsWith(".ts") ? "ts" : "js",
        };
      });
    },
  };
  const before = new Map();
  const note = (path) => before.set(path, stamp(join(root, path)));
  try {
    const result = await build({
      absWorkingDir: root,
      entryPoints: ["server/index.ts"],
      outfile: tmp,
      bundle: true,
      platform: "node",
      target: "node20",
      format: "esm",
      external: EXTERNAL,
      metafile: true,
      logLevel: "silent",
      legalComments: "none",
      plugins: [keepUrls],
      banner: {
        js: 'import { createRequire as __createRequire } from "node:module"; const __bundleUrl = import.meta.url; const require = __createRequire(__bundleUrl);',
      },
    });
    const inputs = Object.keys(result.metafile.inputs);
    for (const path of [...inputs.filter((p) => !p.includes("node_modules")), ...ALSO]) note(path);
    // 打包期间源码又变了：这份不算数，下次再打
    const changed = [...before].some(([path]) => statSync(join(root, path)).mtimeMs > t0);
    const tried = spawnSync(process.execPath, [tmp], {
      cwd: root,
      env: { ...process.env, BOARD_LOAD_ONLY: "1" },
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
    if (tried.status !== 0) throw new Error(`打包好的服务端加载不了：${(tried.stderr || tried.error?.message || "").trim().slice(0, 600)}`);
    renameSync(tmp, js);
    if (!changed) {
      const made = {
        format: FORMAT,
        js: stamp(js),
        external: Object.fromEntries(EXTERNAL.map((n) => [n, packageVersion(root, n)])),
        inputs: Object.fromEntries(before),
      };
      writeFileSync(info, JSON.stringify(made));
    }
    return { files: inputs.length, bytes: statSync(js).size, ms: Date.now() - t0 };
  } catch (err) {
    rmSync(tmp, { force: true });
    rmSync(js, { force: true });
    throw err;
  }
}

/** 命令行：npm run build:server */
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename ?? "")) {
  const root = resolve(import.meta.dirname, "..", "..");
  const r = await buildServerBundle(root);
  console.log(`服务端打包好了：${r.files} 个文件合成 1 个，${Math.round(r.bytes / 1024)} KB，${r.ms} ms`);
}
