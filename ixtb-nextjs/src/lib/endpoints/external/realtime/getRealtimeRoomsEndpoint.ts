import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  getRealtimeRoomsEndpointSchema,
  type IGetRealtimeRoomsEndpointResponse,
} from "fimidx-core/definitions/realtimeApi";
import { getRealtimeActiveRooms } from "fimidx-core/serverHelpers/realtime/realtimeActions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const getRealtimeRoomsEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimeRoomsEndpointResponse
> = async ({ req, session }) => {
  const input = getRealtimeRoomsEndpointSchema.parse(await req.json());
  await authorizeRealtimeProject({
    projectId: input.projectId,
    action: kFimidxPermissions.realtime.read,
    session,
  });

  return getRealtimeActiveRooms(input);
};
