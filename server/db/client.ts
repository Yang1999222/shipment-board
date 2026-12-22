import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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
    releaseDataDirLock(dataDir);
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
    releaseDataDirLock(dataDir); // 只放自己的：不能把别的看板的锁删了
  } catch {
    // ignore unlock races on shutdown
  }
}

/** Fresh in-memory DB for tests. */
export async function createMemoryDb(): Promise<{
  db: AppDb;
  client: PGlite;
}> {
  // 测试里从现成的空库打开（tests/globalSetup.ts 做好的），省掉每次 2–3 秒的初始化
  const template = process.env.PGLITE_EMPTY_TEMPLATE;
  const client = template && existsSync(template) ? new PGlite({ loadDataDir: new Blob([readFileSync(template)]) }) : new PGlite();
  await client.waitReady;
  const db = drizzlePglite({ client, schema });
  trackWrites(client, db);
  return { db, client };
}
