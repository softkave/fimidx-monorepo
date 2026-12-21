import { prepareTestRunEnv } from "fimidx-core/vitest/testRun";
import path from "path";
import { fileURLToPath } from "url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

// Each run owns a fresh Mongo DB and Redis key prefix.
const runEnv = prepareTestRunEnv({ isolateMongoDb: true });

export default defineConfig({
  test: {
    exclude: ["**/api-e2e/**", "**/node_modules/**"],
    // Some integration tests clean up org-wide data (projectId kId0) in the
    // shared run DB, so files must not overlap.
    fileParallelism: false,
    globalSetup: "./vitest.setup.ts",
    env: runEnv,
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      "@": root,
    },
  },
});
