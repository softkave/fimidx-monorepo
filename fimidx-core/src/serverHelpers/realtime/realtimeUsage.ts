import { randomUUID } from "crypto";
import { type IObj, kObjTags } from "../../definitions/obj.js";
import { kByTypes } from "../../definitions/other.js";
import {
  emptyRealtimeUsageTotals,
  listRealtimeUsageDays,
  readRealtimeUsage,
  type RealtimeUsageTotals,
} from "../../realtime/usage.js";
import { createDefaultStorage } from "../../storage/config.js";
import type { IObjStorage } from "../../storage/types.js";
import type { RealtimeRedisContext } from "./realtimeRedis.js";
import { getRealtimeKeys } from "./realtimeKeys.js";
import { getRealtimeRules } from "./realtimeRules.js";

export type IRealtimeUsageObjRecord = RealtimeUsageTotals & {
  /** UTC `YYYY-MM-DD`. */
  day: string;
};

export interface IRealtimeUsageDay extends IRealtimeUsageObjRecord {
  projectId: string;
  connectionMinutes: number;
  updatedAt: Date;
}

const kUsageBy = "fimidx-realtime";

async function findGroupId(projectId: string, storage: IObjStorage) {
  const [keys, rules] = await Promise.all([
    getRealtimeKeys({ projectId, storage }),
    getRealtimeRules({ projectId, storage }),
  ]);
  return keys[0]?.groupId ?? rules[0]?.groupId;
}

/**
 * Copies Redis daily totals for project-days touched since `sinceMs` into the
 * store, replacing earlier copies. Redis holds the running totals, so this is
 * safe to repeat. Returns how many project-days were written.
 */
export async function syncRealtimeUsageToStore(params: {
  ctx: RealtimeRedisContext;
  sinceMs: number;
  storage?: IObjStorage;
  /** Skip if another node synced within this window. */
  lockMs?: number;
}) {
  const { ctx, sinceMs } = params;
  const storage = params.storage ?? createDefaultStorage();
  if (params.lockMs) {
    const acquired = await ctx.redis.set(
      ctx.keys.usageSyncLock(),
      randomUUID(),
      "PX",
      params.lockMs,
      "NX",
    );
    if (!acquired) return 0;
  }

  const groupIds = new Map<string, string | undefined>();
  let written = 0;
  for (const { projectId, day } of await listRealtimeUsageDays(ctx, {
    sinceMs,
  })) {
    if (!groupIds.has(projectId)) {
      groupIds.set(projectId, await findGroupId(projectId, storage));
    }
    // Projects without keys or rules are gone; their usage stays in Redis.
    const groupId = groupIds.get(projectId);
    if (!groupId) continue;

    const totals = await readRealtimeUsage(ctx, { projectId, day });
    const record: IRealtimeUsageObjRecord = { day, ...totals };
    await storage.bulkUpsert({
      items: [record],
      conflictOnKeys: ["day"],
      onConflict: "replace",
      tag: kObjTags.realtimeUsage,
      projectId,
      groupId,
      createdBy: kUsageBy,
      createdByType: kByTypes.system,
      shouldIndex: false,
    });
    written++;
  }
  return written;
}

function objToUsageDay(obj: IObj): IRealtimeUsageDay {
  const record = obj.objRecord as IRealtimeUsageObjRecord;
  const totals = emptyRealtimeUsageTotals();
  for (const field of Object.keys(totals) as (keyof RealtimeUsageTotals)[]) {
    totals[field] = Number(record[field] ?? 0);
  }
  return {
    ...totals,
    day: record.day,
    projectId: obj.projectId,
    connectionMinutes: Math.round((totals.connectionMs / 60_000) * 100) / 100,
    updatedAt: obj.updatedAt,
  };
}

/** Stored daily usage, oldest day first. Lags Redis by one sync interval. */
export async function getRealtimeUsage(params: {
  projectId: string;
  /** Inclusive UTC `YYYY-MM-DD` bounds. */
  fromDay?: string;
  toDay?: string;
  storage?: IObjStorage;
}): Promise<IRealtimeUsageDay[]> {
  const storage = params.storage ?? createDefaultStorage();
  const { objs } = await storage.read({
    query: { metaQuery: { projectId: { eq: params.projectId } } },
    tag: kObjTags.realtimeUsage,
    limit: 1000,
  });

  const byDay = new Map<string, IRealtimeUsageDay>();
  for (const obj of objs) {
    if (obj.projectId !== params.projectId) continue;
    const usage = objToUsageDay(obj);
    if (params.fromDay && usage.day < params.fromDay) continue;
    if (params.toDay && usage.day > params.toDay) continue;
    // Two nodes racing on a first insert can leave duplicates; newest wins.
    const seen = byDay.get(usage.day);
    if (!seen || seen.updatedAt < usage.updatedAt) byDay.set(usage.day, usage);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}
