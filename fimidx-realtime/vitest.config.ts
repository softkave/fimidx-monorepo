import { prepareTestRunEnv } from "fimidx-core/vitest/testRun";
import { defineConfig } from "vitest/config";

// Each run owns a fresh Mongo DB and Redis key prefix.
const runEnv = prepareTestRunEnv({ isolateMongoDb: true });

export default defineConfig({
  test: {
    fileParallelism: false,
    globalSetup: "./vitest.setup.ts",
    env: runEnv,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    exclude: ["**/node_modules/**", "**/build/**"],
  },
});
