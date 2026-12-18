#!/usr/bin/env node
/**
 * Re-copy the pure-TS core of 随身汇率 (suishen-huilv) into src/fx/core/ and
 * its tests into tests/fx/, applying the same small rewrites as the first copy:
 *   - relative imports get a .ts extension (this repo's server uses nodenext);
 *   - `constructor(private x: T) {}` becomes a field + assignment
 *     (this repo enables erasableSyntaxOnly).
 *
 *   node scripts/sync-fx-core.mjs <path-to-suishen-huilv-checkout>
 *
 * Then run `npm test` and review the git diff before committing.
 */
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MODULES = ["money", "calc", "fx", "pricing", "rules", "markup"];
const src = process.argv[2];
if (!src) {
  console.error("用法：node scripts/sync-fx-core.mjs <随身汇率仓库路径>");
  process.exit(1);
}
const root = resolve(import.meta.dirname, "..");
let rev = "unknown";
try {
  rev = execSync("git rev-parse --short HEAD", { cwd: src }).toString().trim();
} catch {
  /* not a git checkout */
}

const header = (mod, extra = "") => `/**
 * 复制自随身汇率 suishen-huilv@${rev} src/core/${mod}/index.ts（纯 TS 核心层）。
 * 只改了 import 路径（加 .ts 扩展名）${extra}。要同步上游请运行 node scripts/sync-fx-core.mjs，
 * 不要在这里直接改逻辑——改上游再同步，两边才不会走偏。
 */
`;

function rewriteParamProps(code) {
  // constructor(private tokens: Token[]) {}  →  field + assignment
  return code.replace(
    /constructor\((private|public|protected|readonly)\s+(\w+):\s*([^)]+)\)\s*\{\s*\}/g,
    (_m, mod, name, type) =>
      `${mod === "readonly" ? "readonly" : mod} ${name}: ${type.trim()};\n  constructor(${name}: ${type.trim()}) {\n    this.${name} = ${name};\n  }`,
  );
}

for (const mod of MODULES) {
  let code = readFileSync(join(src, "src/core", mod, "index.ts"), "utf8");
  const before = code;
  code = code.replace(/from '\.\.\/(\w+)'/g, "from '../$1/index.ts'");
  code = rewriteParamProps(code);
  const extra = code !== before && /constructor\(\w+:/.test(code) ? "，以及把构造参数属性改成普通字段（本仓库开了 erasableSyntaxOnly）" : "";
  mkdirSync(join(root, "src/fx/core", mod), { recursive: true });
  writeFileSync(join(root, "src/fx/core", mod, "index.ts"), header(mod, extra) + code);

  let test = readFileSync(join(src, "src/core", mod, `${mod}.test.ts`), "utf8");
  test = test
    .replace(/from '\.\/index'/g, `from '../../src/fx/core/${mod}/index.ts'`)
    .replace(/from '\.\.\/(\w+)'/g, "from '../../src/fx/core/$1/index.ts'");
  mkdirSync(join(root, "tests/fx"), { recursive: true });
  writeFileSync(join(root, "tests/fx", `${mod}.test.ts`), `// 复制自 suishen-huilv@${rev} src/core/${mod}/${mod}.test.ts\n${test}`);
}
const prop = readFileSync(join(src, "src/core/property.test.ts"), "utf8").replace(
  /from '\.\/(\w+)'/g,
  "from '../../src/fx/core/$1/index.ts'",
);
writeFileSync(join(root, "tests/fx/property.test.ts"), `// 复制自 suishen-huilv@${rev} src/core/property.test.ts\n${prop}`);
for (const f of ["currencies.json", "fallback-rates.json"]) {
  copyFileSync(join(src, "src/assets", f), join(root, "src/fx/assets", f));
}
console.log(`已从 suishen-huilv@${rev} 同步 ${MODULES.length} 个核心模块和测试。请运行 npm test 并检查 git diff。`);
