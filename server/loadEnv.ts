import { config } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Load repo-root `.env` once (secrets stay server-side).
 * Empty values never overwrite — so Cloud Agent / shell-injected secrets win
 * over placeholder blank assignments in `.env`.
 */
export function loadEnv() {
  const path = resolve(process.cwd(), ".env");
  if (!existsSync(path)) return;

  const result = config({ path, quiet: true });
  if (result.error || !result.parsed) return;

  for (const [key, value] of Object.entries(result.parsed)) {
    if (value.trim() === "") {
      // dotenv may have set an empty string; restore prior or delete
      if (!(key in process.env) || process.env[key] === "") {
        delete process.env[key];
      }
      continue;
    }
    // Do not clobber non-empty env already set by the host / Cloud Agent
    if (process.env[key] != null && process.env[key] !== "") continue;
    process.env[key] = value;
  }
}
