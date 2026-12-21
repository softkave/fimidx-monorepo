import { type IGetRealtimeHistoryEndpointResponse } from "fimidx-core/definitions/realtimeApi";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { getRealtimeHistory } from "./realtimeOperations";

export const getRealtimeHistoryEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimeHistoryEndpointResponse
> = async ({ req, session }) => {
  return getRealtimeHistory({ caller: session, input: await req.json() });
};
