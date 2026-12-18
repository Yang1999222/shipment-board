import "dotenv/config";
import { defineConfig } from "drizzle-kit";

/**
 * drizzle-kit（可选工具；看板的迁移是 server/db/migrate.ts 手写的）。
 * 连接串：DATABASE_URL；没有时用 docker-compose.yml 那个本机 Postgres，
 * 密码取 .env 的 POSTGRES_PASSWORD（v2.36.2 起不再有写死的默认密码）。
 */
function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) {
    throw new Error("drizzle-kit：请设置 DATABASE_URL，或在 .env 里设置 POSTGRES_PASSWORD（docker-compose.yml 的 Postgres）");
  }
  const user = process.env.POSTGRES_USER || "wuliu";
  const db = process.env.POSTGRES_DB || "wuliu";
  const port = process.env.POSTGRES_PORT || "5432";
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${port}/${encodeURIComponent(db)}`;
}

export default defineConfig({
  schema: "./server/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl(),
  },
});
