import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  getRealtimeRulesEndpointSchema,
  type IGetRealtimeRulesEndpointResponse,
} from "fimidx-core/definitions/realtimeApi";
import { getRealtimeRules } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const getRealtimeRulesEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetRealtimeRulesEndpointResponse
> = async ({ req, session }) => {
  const { projectId } = getRealtimeRulesEndpointSchema.parse(await req.json());
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  return { rules: await getRealtimeRules({ projectId }) };
};
