import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  getRealtimeKeysEndpointSchema,
  type IGetRealtimeKeysEndpointResponse,
} from "fimidx-core/definitions/realtimeApi";
import { getRealtimeKeys } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const getRealtimeKeysEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimeKeysEndpointResponse
> = async ({ req, session }) => {
  const { projectId } = getRealtimeKeysEndpointSchema.parse(await req.json());
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  return { keys: await getRealtimeKeys({ projectId }) };
};
