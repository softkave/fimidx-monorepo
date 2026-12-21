import assert from "assert";
import { kOwnServerErrorCodes, OwnServerError } from "../../common/error.js";
import type { IObj } from "../../definitions/obj.js";
import { kObjTags } from "../../definitions/obj.js";
import {
  type IRealtimeRule,
  type IRealtimeRuleObjRecord,
  kRealtimeLimits,
  realtimeRoomPatternSchema,
  realtimeRuleSettingsSchema,
} from "../../definitions/realtime.js";
import {
  type AddRealtimeRuleArgs,
  addRealtimeRuleSchema,
  type UpdateRealtimeRuleArgs,
  updateRealtimeRuleSchema,
} from "../../definitions/realtimeApi.js";
import { findConflictingRulePattern } from "../../realtime/rooms.js";
import { createDefaultStorage } from "../../storage/config.js";
import type { IObjStorage } from "../../storage/types.js";
import {
  notifyRealtimePolicyChanged,
  type RealtimeRedisContext,
  withRealtimePolicyLock,
} from "./realtimeRedis.js";

export {
  type AddRealtimeRuleArgs,
  addRealtimeRuleSchema,
  type UpdateRealtimeRuleArgs,
  updateRealtimeRuleSchema,
};

export function objToRealtimeRule(obj: IObj): IRealtimeRule {
  const record = obj.objRecord as IRealtimeRuleObjRecord;
  const settings = realtimeRuleSettingsSchema.parse(record);
  return {
    ...settings,
    id: obj.id,
    projectId: obj.projectId,
    groupId: obj.groupId,
    pattern: record.pattern,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    createdBy: obj.createdBy,
    createdByType: obj.createdByType,
    updatedBy: obj.updatedBy,
    updatedByType: obj.updatedByType,
  };
}

async function readRuleObjs(projectId: string, storage: IObjStorage) {
  const { objs } = await storage.read({
    query: { metaQuery: { projectId: { eq: projectId } } },
    tag: kObjTags.realtimeRule,
    limit: kRealtimeLimits.maxRulesPerProject + 1,
  });
  return objs.filter((obj) => !obj.deletedAt && obj.projectId === projectId);
}

export async function getRealtimeRules(params: {
  projectId: string;
  storage?: IObjStorage;
}): Promise<IRealtimeRule[]> {
  const storage = params.storage ?? createDefaultStorage();
  const objs = await readRuleObjs(params.projectId, storage);
  return objs.map(objToRealtimeRule);
}

function assertNoConflict(existing: IRealtimeRule[], pattern: string) {
  const conflict = findConflictingRulePattern(
    existing.map((rule) => rule.pattern),
    pattern
  );
  assert.ok(
    !conflict,
    new OwnServerError(
      `Rule pattern "${pattern}" overlaps "${conflict}" with equal priority; make one more specific`,
      kOwnServerErrorCodes.Conflict
    )
  );
}

export async function addRealtimeRule(params: {
  projectId: string;
  groupId: string;
  args: AddRealtimeRuleArgs;
  by: string;
  byType: string;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}): Promise<IRealtimeRule> {
  const { projectId, groupId, by, byType } = params;
  const storage = params.storage ?? createDefaultStorage();
  const args = addRealtimeRuleSchema.parse(params.args);

  return withRealtimePolicyLock(
    projectId,
    async () => {
      const existing = (await readRuleObjs(projectId, storage)).map(
        objToRealtimeRule
      );
      assert.ok(
        existing.length < kRealtimeLimits.maxRulesPerProject,
        new OwnServerError(
          `Projects may have at most ${kRealtimeLimits.maxRulesPerProject} realtime rules`,
          kOwnServerErrorCodes.BadRequest
        )
      );
      assertNoConflict(existing, args.pattern);

      const record: IRealtimeRuleObjRecord = args;
      const { newObjs } = await storage.bulkUpsert({
        items: [record],
        conflictOnKeys: [],
        onConflict: "replace",
        tag: kObjTags.realtimeRule,
        projectId,
        groupId,
        createdBy: by,
        createdByType: byType,
        shouldIndex: false,
      });
      assert.ok(
        newObjs.length === 1,
        new OwnServerError("Failed to add realtime rule", 500)
      );
      await notifyRealtimePolicyChanged(projectId, params.redis);
      return objToRealtimeRule(newObjs[0]);
    },
    params.redis
  );
}

export async function updateRealtimeRule(params: {
  projectId: string;
  ruleId: string;
  args: UpdateRealtimeRuleArgs;
  by: string;
  byType: string;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}): Promise<IRealtimeRule> {
  const { projectId, ruleId, by, byType } = params;
  const storage = params.storage ?? createDefaultStorage();
  const args = updateRealtimeRuleSchema.parse(params.args);

  return withRealtimePolicyLock(
    projectId,
    async () => {
      const rules = (await readRuleObjs(projectId, storage)).map(
        objToRealtimeRule
      );
      const current = rules.find((rule) => rule.id === ruleId);
      assert.ok(
        current,
        new OwnServerError("Realtime rule not found", kOwnServerErrorCodes.NotFound)
      );

      const next = realtimeRuleSettingsSchema
        .extend({ pattern: realtimeRoomPatternSchema })
        .parse({ ...current, ...stripUndefined(args) });
      if (next.pattern !== current.pattern) {
        assertNoConflict(
          rules.filter((rule) => rule.id !== ruleId),
          next.pattern
        );
      }

      const record: IRealtimeRuleObjRecord = next;
      const { updatedObjs } = await storage.update({
        query: {
          metaQuery: { id: { eq: ruleId }, projectId: { eq: projectId } },
        },
        tag: kObjTags.realtimeRule,
        update: record,
        updateWay: "replace",
        by,
        byType,
        count: 1,
        shouldIndex: false,
      });
      await notifyRealtimePolicyChanged(projectId, params.redis);
      return updatedObjs[0]
        ? objToRealtimeRule(updatedObjs[0])
        : { ...current, ...next };
    },
    params.redis
  );
}

export async function deleteRealtimeRule(params: {
  projectId: string;
  ruleId: string;
  by: string;
  byType: string;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}) {
  const { projectId, ruleId, by, byType } = params;
  const storage = params.storage ?? createDefaultStorage();
  await withRealtimePolicyLock(
    projectId,
    async () => {
      const exists = (await readRuleObjs(projectId, storage)).some(
        (obj) => obj.id === ruleId
      );
      assert.ok(
        exists,
        new OwnServerError(
          "Realtime rule not found",
          kOwnServerErrorCodes.NotFound
        )
      );
      await storage.bulkDelete({
        query: {
          metaQuery: { id: { eq: ruleId }, projectId: { eq: projectId } },
        },
        tag: kObjTags.realtimeRule,
        deletedBy: by,
        deletedByType: byType,
        deleteMany: false,
        hardDelete: true,
      });
      await notifyRealtimePolicyChanged(projectId, params.redis);
    },
    params.redis
  );
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined)
  ) as Partial<T>;
}
