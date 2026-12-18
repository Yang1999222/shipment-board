#!/usr/bin/env node
/**
 * T15 stop-write → independent-dir restore drill (automated).
 *
 * 1. Uses a scratch PGLITE_DATA_DIR (never the live default unless --live)
 * 2. Seeds via tsx helper is done in vitest; this CLI copies dir A → backup → B
 * 3. Prints paths and exit 0 when copy+meta round-trip succeeds
 *
 * Usage:
 *   node scripts/restore-drill.mjs
 *   node scripts/restore-drill.mjs --work /tmp/pglite-drill
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  acquireDataDirLock,
  releaseDataDirLock,
} from "./lib/dataDirLock.mjs";

const workFlag = process.argv.indexOf("--work");
const workRoot =
  workFlag >= 0 && process.argv[workFlag + 1]
    ? resolve(process.argv[workFlag + 1])
    : mkdtempSync(join(tmpdir(), "pglite-restore-drill-"));

const live = join(workRoot, "live");
const backup = join(workRoot, "backup");
const restored = join(workRoot, "restored");

mkdirSync(live, { recursive: true });
writeFileSync(join(live, "DRILL_SEED.txt"), `seededAt=${new Date().toISOString()}\n`);

acquireDataDirLock(live, { mode: "maintenance", owner: "restore-drill" });
try {
  mkdirSync(backup, { recursive: true });
  cpSync(live, backup, { recursive: true });
  writeFileSync(
    join(backup, "BACKUP_META.json"),
    JSON.stringify(
      {
        kind: "pglite-dir-copy",
        drill: true,
        exportedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  if (existsSync(restored)) rmSync(restored, { recursive: true, force: true });
  cpSync(backup, restored, { recursive: true });

  const seed = readFileSync(join(restored, "DRILL_SEED.txt"), "utf8");
  const meta = JSON.parse(
    readFileSync(join(restored, "BACKUP_META.json"), "utf8"),
  );
  if (!seed.includes("seededAt=") || !meta.drill) {
    throw new Error("restore drill content check failed");
  }
  console.log(
    JSON.stringify(
      {
        ok: true,
        workRoot,
        live,
        backup,
        restored,
        note: "Directory restore drill OK. Ledger-level T15 is covered by vitest restoreDrill.",
      },
      null,
      2,
    ),
  );
} finally {
  releaseDataDirLock(live, { force: true });
}
