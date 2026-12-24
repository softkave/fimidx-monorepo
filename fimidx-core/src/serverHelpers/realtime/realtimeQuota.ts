import { kByTypes } from "../../definitions/other.js";
import { kObjTags } from "../../definitions/obj.js";
import {
  type IRealtimeQuota,
  type IRealtimeQuotaObjRecord,
  kEmptyRealtimeQuota,
  realtimeQuotaSchema,
} from "../../definitions/realtime.js";
import { createDefaultStorage } from "../../storage/config.js";
import type { IObjStorage } from "../../storage/types.js";
import { getRealtimeKeys } from "./realtimeKeys.js";
import {
  notifyRealtimePolicyChanged,
  type RealtimeRedisContext,
} from "./realtimeRedis.js";
import { getRealtimeRules } from "./realtimeRules.js";

const kQuotaBy = "fimidx-realtime-operator";

/** Operator limits for a project; platform defaults apply where null. */
export async function getRealtimeQuota(params: {
  projectId: string;
  storage?: IObjStorage;
}): Promise<IRealtimeQuota> {
  const storage = params.storage ?? createDefaultStorage();
  const { objs } = await storage.read({
    query: { metaQuery: { projectId: { eq: params.projectId } } },
    tag: kObjTags.realtimeQuota,
    limit: 10,
  });
  // Racing first writes can leave two; the newest wins.
  const newest = objs
    .filter((obj) => !obj.deletedAt && obj.projectId === params.projectId)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  if (!newest) return { ...kEmptyRealtimeQuota };
  const { scope: _scope, ...fields } =
    newest.objRecord as Partial<IRealtimeQuotaObjRecord>;
  // Malformed stored values fall back to defaults, never to blocking.
  const parsed = realtimeQuotaSchema.safeParse(fields);
  return parsed.success ? parsed.data : { ...kEmptyRealtimeQuota };
}

/**
 * Replaces the project's quota (omitted fields become null). Nodes pick it up
 * within the policy cache TTL, or at once through the control channel.
 */
export async function setRealtimeQuota(params: {
  projectId: string;
  quota: Partial<IRealtimeQuota>;
  storage?: IObjStorage;
  notify?: boolean;
  ctx?: RealtimeRedisContext;
}): Promise<IRealtimeQuota> {
  const storage = params.storage ?? createDefaultStorage();
  const quota = realtimeQuotaSchema.parse(params.quota);
  const [keys, rules] = await Promise.all([
    getRealtimeKeys({ projectId: params.projectId, storage }),
    getRealtimeRules({ projectId: params.projectId, storage }),
  ]);
  const groupId = keys[0]?.groupId ?? rules[0]?.groupId;
  if (!groupId) {
    throw new Error(
      "Project has no realtime keys or rules, so its group can't be found",
    );
  }

  const record: IRealtimeQuotaObjRecord = { scope: "project", ...quota };
  await storage.bulkUpsert({
    items: [record],
    conflictOnKeys: ["scope"],
    onConflict: "replace",
    tag: kObjTags.realtimeQuota,
    projectId: params.projectId,
    groupId,
    createdBy: kQuotaBy,
    createdByType: kByTypes.system,
    shouldIndex: false,
  });
  if (params.notify !== false) await notifyRealtimePolicyChanged(params.projectId, params.ctx);
  return quota;
}
