/**
 * Export formal ledger JSON (consistency backup for restore drills).
 *
 *   npm run db:export
 *   npm run db:export -- --out backups/ledger.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, getDb } from "../server/db/client.ts";
import { applyMigrations } from "../server/db/migrate.ts";
import { exportLedgerBackup } from "../server/services/ledgerBackup.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outFlag = process.argv.indexOf("--out");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outPath =
  outFlag >= 0 && process.argv[outFlag + 1]
    ? resolve(process.argv[outFlag + 1])
    : join(root, "backups", `ledger-${stamp}.json`);

async function main() {
  const db = await getDb({
    lockMode: "maintenance",
    lockOwner: "db:export",
  });
  await applyMigrations(db);
  const backup = await exportLedgerBackup(db);
  mkdirSync(dirname(outPath), { recursive: true, mode: 0o700 });
  writeFileSync(outPath, JSON.stringify(backup, null, 2), { mode: 0o600 });
  console.log(
    `已导出台账 JSON：${outPath}（orders=${backup.orders.length} packages=${backup.packages.length} events=${backup.events.length}）`,
  );
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
