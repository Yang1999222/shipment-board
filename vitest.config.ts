import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Each server test spins up its own PGlite; unbounded workers run small
    // machines out of memory. Override with VITEST_MAX_WORKERS.
    maxWorkers: Number(process.env.VITEST_MAX_WORKERS || 2),
    // PGlite boot + migrations can exceed 10s on a loaded machine.
    hookTimeout: 60_000,
    // Same for a test body that opens / copies a database: 5 s (the default)
    // timed out on a busy 2-core CI runner while the same commit passed alone.
    testTimeout: 60_000,
    // Tests must not pick up provider keys or the mail account saved on this
    // machine's settings pages (data/provider-settings.json,
    // data/app-settings.json). These paths do not exist.
    env: {
      PROVIDER_SETTINGS_PATH: "node_modules/.tmp/vitest-no-provider-settings.json",
      APP_SETTINGS_PATH: "node_modules/.tmp/vitest-no-app-settings.json",
      // Never call the public FX APIs from tests (fxRates fetch is mocked where tested).
      FX_REFRESH: "0",
      // Never read a real 数据存放位置 pointer from tests.
      STORAGE_LOCATION_PATH: "node_modules/.tmp/vitest-no-storage-location.json",
    },
  },
});
