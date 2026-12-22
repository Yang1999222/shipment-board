/** 做一份空的 PGlite 数据库，给 createMemoryDb 直接打开。里面没有表，迁移照常在每个测试里跑。 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { emptyTemplatePath } from "../vitest.config.ts";

export default async function setup() {
  if (existsSync(emptyTemplatePath)) return;
  const client = new PGlite();
  await client.waitReady;
  const dump = Buffer.from(await (await client.dumpDataDir("none")).arrayBuffer());
  await client.close();
  mkdirSync(dirname(emptyTemplatePath), { recursive: true });
  // 几组测试一起跑时各写各的，最后改名，不会读到写了一半的
  const tmp = `${emptyTemplatePath}.${process.pid}`;
  writeFileSync(tmp, dump);
  renameSync(tmp, emptyTemplatePath);
}
