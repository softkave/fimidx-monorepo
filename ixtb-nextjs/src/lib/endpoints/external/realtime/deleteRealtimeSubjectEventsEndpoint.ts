import { type IDeleteRealtimeSubjectEventsEndpointResponse } from "fimidx-core/definitions/realtimeApi";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { deleteRealtimeSubjectEvents } from "./realtimeOperations";

export const deleteRealtimeSubjectEventsEndpoint: NextMaybeAuthenticatedEndpointFn<
  IDeleteRealtimeSubjectEventsEndpointResponse
> = async ({ req, session }) => {
  return deleteRealtimeSubjectEvents({
    caller: session,
    via: "api",
    input: await req.json(),
  });
};
