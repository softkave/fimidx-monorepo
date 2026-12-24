import { type IGetRealtimeRoomsEndpointResponse } from "fimidx-core/definitions/realtimeApi";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { listRealtimeRooms } from "./realtimeOperations";

export const getRealtimeRoomsEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimeRoomsEndpointResponse
> = async ({ req, session }) => {
  return listRealtimeRooms({ caller: session, input: await req.json() });
};
