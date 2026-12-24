import { type IGetRealtimeUsageEndpointResponse } from "fimidx-core/definitions/realtimeApi";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { getRealtimeUsageDays } from "./realtimeOperations";

export const getRealtimeUsageEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimeUsageEndpointResponse
> = async ({ req, session }) => {
  return getRealtimeUsageDays({ caller: session, input: await req.json() });
};
