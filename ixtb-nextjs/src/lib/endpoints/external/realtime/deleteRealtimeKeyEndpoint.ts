import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { deleteRealtimeKeyEndpointSchema } from "fimidx-core/definitions/realtimeApi";
import { deleteRealtimeKey } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

/** Connections authenticated with the key close with 4401 within a recheck. */
export const deleteRealtimeKeyEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async ({ req, session }) => {
  const { projectId, keyId } = deleteRealtimeKeyEndpointSchema.parse(
    await req.json(),
  );
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  await deleteRealtimeKey({ projectId, keyId, ...session.getBy() });
};
