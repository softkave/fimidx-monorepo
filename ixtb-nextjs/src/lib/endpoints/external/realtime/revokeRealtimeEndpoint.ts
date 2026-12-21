import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { revokeRealtimeEndpointSchema } from "fimidx-core/definitions/realtimeApi";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const revokeRealtimeEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async ({ req, session }) => {
  const input = revokeRealtimeEndpointSchema.parse(await req.json());
  await authorizeRealtimeProject({
    projectId: input.projectId,
    action: kFimidxPermissions.realtime.kick,
    session,
  });

  await revokeRealtimeAccess(input);
};
