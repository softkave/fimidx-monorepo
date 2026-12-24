import { defineConfig } from "vitest/config";
import { envVars } from "./src/definitions/coreConfig";
import { getFimidaraSourceMapsFolder } from "./src/vitest/fimidara";
import { prepareTestRunEnv } from "./src/vitest/testRun";

// Each run owns a fresh Mongo DB, Redis key prefix and fimidara subtree, so
// cleanup can't touch other checkouts or concurrent runs.
const runEnv = prepareTestRunEnv({ isolateMongoDb: true });

export default defineConfig({
  test: {
    // Integration tests share one MongoDB — run files sequentially to avoid races.
    fileParallelism: false,
    globalSetup: "./vitest.setup.ts",
    env: {
      ...process.env,
      ...runEnv,
      [envVars.FIMIDARA_SOURCE_MAPS_FOLDERPATH]: getFimidaraSourceMapsFolder(),
    },
  },
});
