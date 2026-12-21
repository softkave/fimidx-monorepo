import path from "path";
import { envVars } from "../definitions/coreConfig.js";
import { kTestRunEnvVars } from "./testRun.js";

/** Per-run fimidara folder so cleanup can only touch this run's uploads. */
export function getFimidaraSourceMapsFolder() {
  const original = process.env[envVars.FIMIDARA_SOURCE_MAPS_FOLDERPATH];
  const runId = process.env[kTestRunEnvVars.runId];
  if (!runId) {
    throw new Error("Call prepareTestRunEnv() before getFimidaraSourceMapsFolder()");
  }

  return path.join(original ?? "", `source-maps-${runId}`);
}
