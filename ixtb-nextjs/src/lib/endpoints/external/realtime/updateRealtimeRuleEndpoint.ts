import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  type IRealtimeRuleEndpointResponse,
  updateRealtimeRuleEndpointSchema,
} from "fimidx-core/definitions/realtimeApi";
import { updateRealtimeRule } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const updateRealtimeRuleEndpoint: NextMaybeAuthenticatedEndpointFn<
  IRealtimeRuleEndpointResponse
> = async ({ req, session }) => {
  const { projectId, ruleId, update } = updateRealtimeRuleEndpointSchema.parse(
    await req.json(),
  );
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  const rule = await updateRealtimeRule({
    projectId,
    ruleId,
    args: update,
    ...session.getBy(),
  });
  return { rule };
};
