/**
 * 试着打开一份备份：在内存里恢复一次，每张表读一遍。不碰正在用的数据库。
 * 看板备份完会单独开一个进程跑它（免得占住看板）；也可以手动跑：
 *   node scripts/check-backup.mjs backups/auto/pglite-….tar.gz
 * 加密的备份从环境变量 BACKUP_PASSWORD 取密码。最后一行是 JSON 结果。
 */
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { decryptBackup, ENC_SUFFIX } from "./lib/backupCrypto.mjs";

const file = process.argv[2];
const done = (result) => {
  process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
};
try {
  if (!file) throw new Error("没有写要检查哪一份备份");
  const raw = await readFile(file);
  const plain = file.endsWith(ENC_SUFFIX) ? decryptBackup(raw, process.env.BACKUP_PASSWORD || "") : raw;
  const pg = new PGlite({ loadDataDir: new Blob([new Uint8Array(plain)]) });
  await pg.waitReady;
  const { rows } = await pg.query("select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname not in ('pg_catalog', 'information_schema')");
  for (const { t } of rows) await pg.query(`select count(*) from ${t}`);
  done({ ok: true, tables: rows.length });
} catch (err) {
  done({ ok: false, message: err instanceof Error ? err.message : String(err) });
}
