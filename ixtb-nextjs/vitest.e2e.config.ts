import { prepareTestRunEnv } from "fimidx-core/vitest/testRun";
import { defineConfig } from "vitest/config";

// api-e2e talks to a separately started server that reads the configured DB,
// so keep MONGO_DB_NAME but still scope Redis keys and guard cleanup.
const runEnv = prepareTestRunEnv({ isolateMongoDb: false });

export default defineConfig({
  test: {
    include: ["api-e2e/**/*.test.ts"],
    testTimeout: 20_000, // 20 seconds
    hookTimeout: 10_000, // 10 seconds
    globalSetup: ["./vitest.e2e.setup.ts"],
    fileParallelism: false,
    env: runEnv,
  },
});
