import { fimidxConsoleLogger } from "../../common/logger/fimidx-console-logger.js";
import { type IObj, kObjTags } from "../../definitions/obj.js";
import type {
  RealtimeServerMessage,
  RealtimeServerPublishResult,
} from "../../definitions/realtimeApi.js";
import { createDefaultStorage } from "../../storage/config.js";
import type { IObjStorage } from "../../storage/types.js";

export const kRealtimeAuditActions = {
  publish: "publish",
  kick: "kick",
  revoke: "revoke",
  deleteSubjectEvents: "delete_subject_events",
} as const;

export type RealtimeAuditAction =
  (typeof kRealtimeAuditActions)[keyof typeof kRealtimeAuditActions];

export type RealtimeAuditVia = "api" | "mcp";

export interface IRealtimeAuditObjRecord {
  action: RealtimeAuditAction;
  via: RealtimeAuditVia;
  userId: string | null;
  clientTokenId: string | null;
  /** What was asked for, without message payloads. */
  details: Record<string, unknown>;
  outcome: "ok" | "error";
  error: string | null;
}

export interface IRealtimeAuditEvent extends IRealtimeAuditObjRecord {
  id: string;
  projectId: string;
  groupId: string;
  createdAt: Date;
}

export interface RealtimeAuditActor {
  userId?: string | null;
  clientTokenId?: string | null;
  by: string;
  byType: string;
}

export function summarizeRealtimePublish(messages: RealtimeServerMessage[]) {
  return {
    messages: messages.map((message) => ({
      room: message.room,
      toUsers: message.toUsers?.length,
      event: message.event,
      id: message.id,
      ephemeral: message.ephemeral,
    })),
  };
}

export function summarizeRealtimePublishResults(
  results: RealtimeServerPublishResult[],
) {
  const statuses: Record<string, number> = {};
  for (const result of results) {
    statuses[result.status] = (statuses[result.status] ?? 0) + 1;
  }
  return { statuses };
}

function stripUndefined(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  );
}

export async function recordRealtimeAudit(params: {
  projectId: string;
  groupId: string;
  actor: RealtimeAuditActor;
  record: Omit<IRealtimeAuditObjRecord, "userId" | "clientTokenId">;
  storage?: IObjStorage;
}) {
  const { projectId, groupId, actor } = params;
  const storage = params.storage ?? createDefaultStorage();
  const record: IRealtimeAuditObjRecord = {
    ...params.record,
    details: JSON.parse(JSON.stringify(stripUndefined(params.record.details))),
    userId: actor.userId ?? null,
    clientTokenId: actor.clientTokenId ?? null,
  };
  await storage.bulkUpsert({
    items: [record],
    conflictOnKeys: [],
    onConflict: "replace",
    tag: kObjTags.realtimeAudit,
    projectId,
    groupId,
    createdBy: actor.by,
    createdByType: actor.byType,
    shouldIndex: false,
  });
}

/**
 * Runs a realtime write and records who did it and how it went. The action's
 * own result or error is returned unchanged; a failed audit write is logged
 * rather than failing an action that already happened.
 */
export async function auditRealtimeAction<T>(params: {
  projectId: string;
  groupId: string;
  actor: RealtimeAuditActor;
  action: RealtimeAuditAction;
  via: RealtimeAuditVia;
  details: Record<string, unknown>;
  run: () => Promise<T>;
  summarizeResult?: (result: T) => Record<string, unknown>;
  storage?: IObjStorage;
}): Promise<T> {
  const { run, summarizeResult, ...rest } = params;
  const record = async (
    outcome: IRealtimeAuditObjRecord["outcome"],
    details: Record<string, unknown>,
    error: string | null,
  ) => {
    try {
      await recordRealtimeAudit({
        ...rest,
        record: { action: rest.action, via: rest.via, details, outcome, error },
      });
    } catch (auditError) {
      fimidxConsoleLogger.error({
        message: "Failed to record realtime audit event",
        projectId: rest.projectId,
        action: rest.action,
        error: auditError,
      });
    }
  };

  let result: T;
  try {
    result = await run();
  } catch (error) {
    await record(
      "error",
      rest.details,
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  }

  await record(
    "ok",
    summarizeResult
      ? { ...rest.details, result: summarizeResult(result) }
      : rest.details,
    null,
  );
  return result;
}

function objToRealtimeAuditEvent(obj: IObj): IRealtimeAuditEvent {
  const record = obj.objRecord as IRealtimeAuditObjRecord;
  return {
    id: obj.id,
    projectId: obj.projectId,
    groupId: obj.groupId,
    createdAt: obj.createdAt,
    action: record.action,
    via: record.via,
    userId: record.userId,
    clientTokenId: record.clientTokenId,
    details: record.details,
    outcome: record.outcome,
    error: record.error,
  };
}

/** Newest first. */
export async function getRealtimeAuditEvents(params: {
  projectId: string;
  limit?: number;
  storage?: IObjStorage;
}): Promise<IRealtimeAuditEvent[]> {
  const storage = params.storage ?? createDefaultStorage();
  const { objs } = await storage.read({
    query: { metaQuery: { projectId: { eq: params.projectId } } },
    tag: kObjTags.realtimeAudit,
    limit: params.limit ?? 50,
    sort: [{ field: "createdAt", direction: "desc" }],
  });
  return objs
    .filter((obj) => obj.projectId === params.projectId)
    .map(objToRealtimeAuditEvent);
}
