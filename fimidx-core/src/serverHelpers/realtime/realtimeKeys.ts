import assert from "assert";
import { v7 as uuidv7 } from "uuid";
import { kOwnServerErrorCodes, OwnServerError } from "../../common/error.js";
import type { IObj } from "../../definitions/obj.js";
import { kObjTags } from "../../definitions/obj.js";
import {
  type IRealtimeKey,
  type IRealtimeKeyObjRecord,
  kRealtimeKeyStatus,
  kRealtimeLimits,
  type RealtimeKeyStatus,
  realtimeOriginSchema,
  realtimePublicKeySchema,
} from "../../definitions/realtime.js";
import { createDefaultStorage } from "../../storage/config.js";
import type { IObjStorage } from "../../storage/types.js";
import { z } from "zod";
import {
  notifyRealtimePolicyChanged,
  type RealtimeRedisContext,
  withRealtimePolicyLock,
} from "./realtimeRedis.js";

export const addRealtimeKeySchema = z.object({
  name: z.string().min(1).max(100),
  publicKey: realtimePublicKeySchema,
  /** Defaults to `fimidx:project:<projectId>`. */
  issuer: z.string().min(1).max(200).optional(),
  allowedOrigins: z
    .array(realtimeOriginSchema)
    .max(kRealtimeLimits.maxOriginsPerKey)
    .default([]),
  allowNoOrigin: z.boolean().default(false),
});

export const updateRealtimeKeySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  status: z.enum([kRealtimeKeyStatus.active, kRealtimeKeyStatus.disabled]).optional(),
  allowedOrigins: z
    .array(realtimeOriginSchema)
    .max(kRealtimeLimits.maxOriginsPerKey)
    .optional(),
  allowNoOrigin: z.boolean().optional(),
});

export type AddRealtimeKeyArgs = z.input<typeof addRealtimeKeySchema>;
export type UpdateRealtimeKeyArgs = z.input<typeof updateRealtimeKeySchema>;

export function defaultRealtimeIssuer(projectId: string) {
  return `fimidx:project:${projectId}`;
}

export function objToRealtimeKey(obj: IObj): IRealtimeKey {
  const record = obj.objRecord as IRealtimeKeyObjRecord;
  return {
    id: obj.id,
    projectId: obj.projectId,
    groupId: obj.groupId,
    kid: record.kid,
    name: record.name,
    publicKey: record.publicKey,
    issuer: record.issuer,
    status: record.status,
    allowedOrigins: record.allowedOrigins ?? [],
    allowNoOrigin: record.allowNoOrigin ?? false,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    createdBy: obj.createdBy,
    createdByType: obj.createdByType,
    updatedBy: obj.updatedBy,
    updatedByType: obj.updatedByType,
  };
}

async function readKeyObjs(projectId: string, storage: IObjStorage) {
  const { objs } = await storage.read({
    query: { metaQuery: { projectId: { eq: projectId } } },
    tag: kObjTags.realtimeKey,
    limit: kRealtimeLimits.maxKeysPerProject * 2,
  });
  return objs.filter((obj) => !obj.deletedAt && obj.projectId === projectId);
}

export async function getRealtimeKeys(params: {
  projectId: string;
  storage?: IObjStorage;
}): Promise<IRealtimeKey[]> {
  const storage = params.storage ?? createDefaultStorage();
  const objs = await readKeyObjs(params.projectId, storage);
  return objs.map(objToRealtimeKey);
}

export async function addRealtimeKey(params: {
  projectId: string;
  groupId: string;
  args: AddRealtimeKeyArgs;
  by: string;
  byType: string;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}): Promise<IRealtimeKey> {
  const { projectId, groupId, by, byType } = params;
  const storage = params.storage ?? createDefaultStorage();
  const args = addRealtimeKeySchema.parse(params.args);

  return withRealtimePolicyLock(
    projectId,
    async () => {
      const existing = await readKeyObjs(projectId, storage);
      assert.ok(
        existing.length < kRealtimeLimits.maxKeysPerProject,
        new OwnServerError(
          `Projects may have at most ${kRealtimeLimits.maxKeysPerProject} realtime keys`,
          kOwnServerErrorCodes.BadRequest
        )
      );
      assert.ok(
        !existing.some(
          (obj) =>
            (obj.objRecord as IRealtimeKeyObjRecord).publicKey === args.publicKey
        ),
        new OwnServerError(
          "This public key is already registered",
          kOwnServerErrorCodes.Conflict
        )
      );

      const record: IRealtimeKeyObjRecord = {
        kid: `rk_${uuidv7()}`,
        name: args.name,
        publicKey: args.publicKey,
        issuer: args.issuer ?? defaultRealtimeIssuer(projectId),
        status: kRealtimeKeyStatus.active,
        allowedOrigins: args.allowedOrigins,
        allowNoOrigin: args.allowNoOrigin,
      };
      const { newObjs } = await storage.bulkUpsert({
        items: [record],
        conflictOnKeys: [],
        onConflict: "replace",
        tag: kObjTags.realtimeKey,
        projectId,
        groupId,
        createdBy: by,
        createdByType: byType,
        shouldIndex: false,
      });
      assert.ok(
        newObjs.length === 1,
        new OwnServerError("Failed to add realtime key", 500)
      );
      await notifyRealtimePolicyChanged(projectId, params.redis);
      return objToRealtimeKey(newObjs[0]);
    },
    params.redis
  );
}

export async function updateRealtimeKey(params: {
  projectId: string;
  keyId: string;
  args: UpdateRealtimeKeyArgs;
  by: string;
  byType: string;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}): Promise<IRealtimeKey> {
  const { projectId, keyId, by, byType } = params;
  const storage = params.storage ?? createDefaultStorage();
  const args = updateRealtimeKeySchema.parse(params.args);
  const existing = (await readKeyObjs(projectId, storage)).find(
    (obj) => obj.id === keyId
  );
  assert.ok(
    existing,
    new OwnServerError("Realtime key not found", kOwnServerErrorCodes.NotFound)
  );

  const update: Partial<IRealtimeKeyObjRecord> = {};
  if (args.name !== undefined) update.name = args.name;
  if (args.status !== undefined) update.status = args.status as RealtimeKeyStatus;
  if (args.allowedOrigins !== undefined)
    update.allowedOrigins = args.allowedOrigins;
  if (args.allowNoOrigin !== undefined) update.allowNoOrigin = args.allowNoOrigin;

  const { updatedObjs } = await storage.update({
    query: {
      metaQuery: { id: { eq: keyId }, projectId: { eq: projectId } },
    },
    tag: kObjTags.realtimeKey,
    update,
    updateWay: "shallowMerge",
    by,
    byType,
    count: 1,
    shouldIndex: false,
  });
  await notifyRealtimePolicyChanged(projectId, params.redis);
  return objToRealtimeKey(updatedObjs[0] ?? existing);
}

export async function deleteRealtimeKey(params: {
  projectId: string;
  keyId: string;
  by: string;
  byType: string;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}) {
  const { projectId, keyId, by, byType } = params;
  const storage = params.storage ?? createDefaultStorage();
  await storage.bulkDelete({
    query: {
      metaQuery: { id: { eq: keyId }, projectId: { eq: projectId } },
    },
    tag: kObjTags.realtimeKey,
    deletedBy: by,
    deletedByType: byType,
    deleteMany: false,
    hardDelete: true,
  });
  await notifyRealtimePolicyChanged(projectId, params.redis);
}
