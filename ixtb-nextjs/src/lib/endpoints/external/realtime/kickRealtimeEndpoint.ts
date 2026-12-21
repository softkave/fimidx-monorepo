import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { kickRealtimeEndpointSchema } from "fimidx-core/definitions/realtimeApi";
import { kickRealtimeConnections } from "fimidx-core/serverHelpers/realtime/realtimeActions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const kickRealtimeEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async ({ req, session }) => {
  const input = kickRealtimeEndpointSchema.parse(await req.json());
  await authorizeRealtimeProject({
    projectId: input.projectId,
    action: kFimidxPermissions.realtime.kick,
    session,
  });

  await kickRealtimeConnections(input);
};
