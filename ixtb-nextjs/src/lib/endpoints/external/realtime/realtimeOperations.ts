import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kByTypes } from "fimidx-core/definitions/other";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import type {
  GetRealtimeRoomsEndpointArgs,
  IGetRealtimeRoomsEndpointResponse,
  RealtimeServerMessage,
  RealtimeServerPublishResult,
} from "fimidx-core/definitions/realtimeApi";
import {
  getRealtimeRoomsEndpointSchema,
  kickRealtimeEndpointSchema,
  revokeRealtimeEndpointSchema,
} from "fimidx-core/definitions/realtimeApi";
import {
  getRealtimeActiveRooms,
  kickRealtimeConnections,
  publishRealtimeServerMessages,
} from "fimidx-core/serverHelpers/realtime/realtimeActions";
import {
  auditRealtimeAction,
  kRealtimeAuditActions,
  type RealtimeAuditActor,
  type RealtimeAuditVia,
  summarizeRealtimePublish,
  summarizeRealtimePublishResults,
} from "fimidx-core/serverHelpers/realtime/realtimeAudit";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
import type { z } from "zod";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

/** A user, or a client token acting for its creator. Token permissions win. */
export interface RealtimeCaller {
  userId?: string;
  clientToken?: IClientToken;
}

function auditActor(caller: RealtimeCaller): RealtimeAuditActor {
  if (caller.clientToken) {
    return {
      userId: caller.userId ?? null,
      clientTokenId: caller.clientToken.id,
      by: caller.clientToken.id,
      byType: kByTypes.clientToken,
    };
  }
  return {
    userId: caller.userId ?? null,
    clientTokenId: null,
    by: caller.userId ?? "",
    byType: kByTypes.user,
  };
}

/** Message IDs dedupe per caller, so two callers can't collide. */
function publisherOf(caller: RealtimeCaller) {
  return caller.clientToken
    ? `token:${caller.clientToken.id}`
    : `user:${caller.userId}`;
}

export async function listRealtimeRooms(params: {
  caller: RealtimeCaller;
  input: GetRealtimeRoomsEndpointArgs;
}): Promise<IGetRealtimeRoomsEndpointResponse> {
  const input = getRealtimeRoomsEndpointSchema.parse(params.input);
  await authorizeRealtimeProject({
    projectId: input.projectId,
    action: kFimidxPermissions.realtime.read,
    session: params.caller,
  });
  return getRealtimeActiveRooms(input);
}

export async function publishRealtime(params: {
  caller: RealtimeCaller;
  via: RealtimeAuditVia;
  projectId: string;
  messages: RealtimeServerMessage[];
}): Promise<RealtimeServerPublishResult[]> {
  const { caller, projectId, messages } = params;
  const project = await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.publish,
    session: caller,
  });
  return auditRealtimeAction({
    projectId,
    groupId: project.orgId,
    actor: auditActor(caller),
    action: kRealtimeAuditActions.publish,
    via: params.via,
    details: summarizeRealtimePublish(messages),
    run: () =>
      publishRealtimeServerMessages({
        projectId,
        messages,
        publisher: publisherOf(caller),
      }),
    summarizeResult: summarizeRealtimePublishResults,
  });
}

export async function kickRealtime(params: {
  caller: RealtimeCaller;
  via: RealtimeAuditVia;
  input: z.input<typeof kickRealtimeEndpointSchema>;
}) {
  const input = kickRealtimeEndpointSchema.parse(params.input);
  const project = await authorizeRealtimeProject({
    projectId: input.projectId,
    action: kFimidxPermissions.realtime.kick,
    session: params.caller,
  });
  const { projectId: _projectId, ...details } = input;
  await auditRealtimeAction({
    projectId: input.projectId,
    groupId: project.orgId,
    actor: auditActor(params.caller),
    action: kRealtimeAuditActions.kick,
    via: params.via,
    details,
    run: () => kickRealtimeConnections(input),
  });
}

export async function revokeRealtime(params: {
  caller: RealtimeCaller;
  via: RealtimeAuditVia;
  input: z.input<typeof revokeRealtimeEndpointSchema>;
}) {
  const input = revokeRealtimeEndpointSchema.parse(params.input);
  const project = await authorizeRealtimeProject({
    projectId: input.projectId,
    action: kFimidxPermissions.realtime.kick,
    session: params.caller,
  });
  const { projectId: _projectId, ...details } = input;
  await auditRealtimeAction({
    projectId: input.projectId,
    groupId: project.orgId,
    actor: auditActor(params.caller),
    action: kRealtimeAuditActions.revoke,
    via: params.via,
    details,
    run: () => revokeRealtimeAccess(input),
  });
}
