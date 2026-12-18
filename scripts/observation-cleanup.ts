/**
 * G5 §10.6 observation cleanup gate.
 * Default dry-run. Archive with: --apply --i-have-backup
 */
import {
  copyFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { closeDb, getDataDir, getDb } from "../server/db/client.ts";
import { applyMigrations } from "../server/db/migrate.ts";
import {
  getObservationStatus,
  suggestedSnapshotArchivePath,
} from "../server/services/observationCleanup.ts";
import { isLegacyInRepoSnapshotPath } from "../server/services/snapshotPath.ts";

const apply = process.argv.includes("--apply");
const confirmed = process.argv.includes("--i-have-backup");

async function main() {
  const db = await getDb({
    lockMode: "runtime",
    lockOwner: "observation-cleanup",
  });
  try {
    await applyMigrations(db);
    const status = await getObservationStatus(db);
    const archiveTo = suggestedSnapshotArchivePath();

    console.log("=== Observation cleanup (dry-run unless --apply) ===");
    console.log(`dataDir: ${getDataDir()}`);
    console.log(`readyToArchiveSnapshot: ${status.readyToArchiveSnapshot}`);
    console.log(`snapshot: ${status.snapshot.path}`);
    console.log(
      `  in-repo default: ${status.snapshot.usingDefaultInRepo} exists=${status.snapshot.exists} bytes=${status.snapshot.bytes}`,
    );
    console.log(
      `ledger: orders=${status.ledger.orderCount} releasedBatches=${status.ledger.releasedBatches} syncedMirrors=${status.ledger.syncedMirrors}`,
    );
    console.log("checks:");
    for (const c of status.checks) {
      console.log(`  [${c.ok ? "ok" : "!!"}] ${c.id}: ${c.detail}`);
    }
    if (status.blockers.length) {
      console.log("blockers:");
      for (const b of status.blockers) console.log(`  - ${b}`);
    }
    console.log(
      "browser localStorage keys (clear manually after drafts imported):",
    );
    for (const k of status.localStorageKeys) console.log(`  - ${k}`);
    console.log(`suggested archive: ${archiveTo}`);
    console.log(status.archiveHint);

    if (!apply) {
      return;
    }
    if (!confirmed) {
      console.error(
        "Refusing --apply without --i-have-backup (confirm db:backup / ledger export).",
      );
      process.exit(2);
    }
    if (!status.snapshot.exists) {
      throw new Error("snapshot file missing — nothing to archive");
    }
    if (
      !status.snapshot.usingDefaultInRepo ||
      !isLegacyInRepoSnapshotPath(status.snapshot.path)
    ) {
      throw new Error("snapshot already not the legacy in-repo path");
    }
    if (!status.readyToArchiveSnapshot) {
      throw new Error(
        "not readyToArchiveSnapshot — fix observation checks first",
      );
    }

    mkdirSync(dirname(archiveTo), { recursive: true });
    copyFileSync(status.snapshot.path, archiveTo);
    const bak = `${status.snapshot.path}.bak`;
    renameSync(status.snapshot.path, bak);
    const stub = {
      source: "archived",
      asOfLabel: `archived → ${archiveTo}`,
      syncedAt: new Date().toISOString(),
      orders: [],
      note: "In-repo snapshot archived during G5 observation cleanup. Set NOTION_SNAPSHOT_PATH to the archive if trial import still needed.",
    };
    writeFileSync(status.snapshot.path, `${JSON.stringify(stub, null, 2)}\n`);
    console.log(`archived copy: ${archiveTo}`);
    console.log(`moved original to: ${bak}`);
    console.log(`wrote empty stub: ${status.snapshot.path}`);
    console.log("APPLY done");
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
