import type { RealtimePolicyLoader } from "../../realtime/policyCache.js";
import { createDefaultStorage } from "../../storage/config.js";
import type { IObjStorage } from "../../storage/types.js";
import { getRealtimeKeys } from "./realtimeKeys.js";
import { getRealtimeQuota } from "./realtimeQuota.js";
import { getRealtimeRules } from "./realtimeRules.js";

/** Mongo-backed policy loader for socket nodes. */
export function createStorageRealtimePolicyLoader(
  storage: IObjStorage = createDefaultStorage()
): RealtimePolicyLoader {
  return {
    loadKeys: (projectId) => getRealtimeKeys({ projectId, storage }),
    loadRules: (projectId) => getRealtimeRules({ projectId, storage }),
    loadQuota: (projectId) => getRealtimeQuota({ projectId, storage }),
  };
}
