import { type IGetRealtimePresenceEndpointResponse } from "fimidx-core/definitions/realtimeApi";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { getRealtimePresence } from "./realtimeOperations";

export const getRealtimePresenceEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimePresenceEndpointResponse
> = async ({ req, session }) => {
  return getRealtimePresence({ caller: session, input: await req.json() });
};
