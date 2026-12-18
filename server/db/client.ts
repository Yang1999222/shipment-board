import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema.ts";
import { trackWrites } from "./writeEpoch.ts";
import {
  acquireDataDirLock,
  releaseDataDirLock,
} from "./dataDirLock.ts";

const here = dirname(fileURLToPath(import.meta.url));
const defaultDataDir = resolve(here, "../../data/pglite");

export type AppDb = ReturnType<typeof drizzlePglite<typeof schema>>;

let singleton: { db: AppDb; client: PGlite; dataDir: string } | null = null;

export function getDataDir(): string {
  return process.env.PGLITE_DATA_DIR || defaultDataDir;
}

export async function getDb(opts?: {
  lockOwner?: string;
  lockMode?: "runtime" | "maintenance";
}): Promise<AppDb> {
  if (singleton) return singleton.db;
  const dataDir = getDataDir();
  mkdirSync(dataDir, { recursive: true });
  acquireDataDirLock(dataDir, {
    mode: opts?.lockMode || "runtime",
    owner: opts?.lockOwner || "api",
  });
  try {
    const client = new PGlite(dataDir);
    await client.waitReady;
    const db = drizzlePglite({ client, schema });
    trackWrites(client, db);
    singleton = { db, client, dataDir };
    return db;
  } catch (err) {
    releaseDataDirLock(dataDir, { force: true });
    throw err;
  }
}

/** The live PGlite behind getDb() (null before it opens, or in tests). */
export function getDbClient(): PGlite | null {
  return singleton?.client ?? null;
}

export async function closeDb(): Promise<void> {
  if (!singleton) return;
  const { client, dataDir } = singleton;
  await client.close();
  singleton = null;
  try {
    releaseDataDirLock(dataDir, { force: true });
  } catch {
    // ignore unlock races on shutdown
  }
}

/** Fresh in-memory DB for tests. */
export async function createMemoryDb(): Promise<{
  db: AppDb;
  client: PGlite;
}> {
  const client = new PGlite();
  await client.waitReady;
  const db = drizzlePglite({ client, schema });
  trackWrites(client, db);
  return { db, client };
}
