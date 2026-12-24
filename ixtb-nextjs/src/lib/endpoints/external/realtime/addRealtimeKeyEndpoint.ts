import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  addRealtimeKeyEndpointSchema,
  type IRealtimeKeyEndpointResponse,
} from "fimidx-core/definitions/realtimeApi";
import { addRealtimeKey } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const addRealtimeKeyEndpoint: NextMaybeAuthenticatedEndpointFn<
  IRealtimeKeyEndpointResponse
> = async ({ req, session }) => {
  const { projectId, ...args } = addRealtimeKeyEndpointSchema.parse(
    await req.json(),
  );
  const project = await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  const key = await addRealtimeKey({
    projectId,
    groupId: project.orgId,
    args,
    ...session.getBy(),
  });
  return { key };
};
