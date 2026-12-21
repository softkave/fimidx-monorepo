import {
  type IPublishRealtimeEndpointResponse,
  publishRealtimeEndpointSchema,
} from "fimidx-core/definitions/realtimeApi";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { publishRealtime } from "./realtimeOperations";

export const publishRealtimeEndpoint: NextMaybeAuthenticatedEndpointFn<
  IPublishRealtimeEndpointResponse
> = async ({ req, session }) => {
  const { projectId, messages } = publishRealtimeEndpointSchema.parse(
    await req.json(),
  );
  const results = await publishRealtime({
    caller: session,
    via: "api",
    projectId,
    messages,
  });
  return { results };
};
