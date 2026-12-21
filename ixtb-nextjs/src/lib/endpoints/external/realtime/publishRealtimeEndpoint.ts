import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  type IPublishRealtimeEndpointResponse,
  publishRealtimeEndpointSchema,
} from "fimidx-core/definitions/realtimeApi";
import { publishRealtimeServerMessages } from "fimidx-core/serverHelpers/realtime/realtimeActions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const publishRealtimeEndpoint: NextMaybeAuthenticatedEndpointFn<
  IPublishRealtimeEndpointResponse
> = async ({ req, session }) => {
  const { projectId, messages } = publishRealtimeEndpointSchema.parse(
    await req.json(),
  );
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.publish,
    session,
  });

  const results = await publishRealtimeServerMessages({
    projectId,
    messages,
    // Message IDs dedupe per caller, so two callers can't collide.
    publisher: session.clientToken
      ? `token:${session.clientToken.id}`
      : `user:${session.userId}`,
  });
  return { results };
};
