import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  type IRealtimeKeyEndpointResponse,
  updateRealtimeKeyEndpointSchema,
} from "fimidx-core/definitions/realtimeApi";
import { updateRealtimeKey } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

/** Rotate by adding a new key, moving signers to it, then disabling this one. */
export const updateRealtimeKeyEndpoint: NextMaybeAuthenticatedEndpointFn<
  IRealtimeKeyEndpointResponse
> = async ({ req, session }) => {
  const { projectId, keyId, update } = updateRealtimeKeyEndpointSchema.parse(
    await req.json(),
  );
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  const key = await updateRealtimeKey({
    projectId,
    keyId,
    args: update,
    ...session.getBy(),
  });
  return { key };
};
