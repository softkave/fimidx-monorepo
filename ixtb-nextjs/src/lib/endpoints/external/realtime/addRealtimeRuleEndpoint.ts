import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  addRealtimeRuleEndpointSchema,
  type IRealtimeRuleEndpointResponse,
} from "fimidx-core/definitions/realtimeApi";
import { addRealtimeRule } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

export const addRealtimeRuleEndpoint: NextMaybeAuthenticatedEndpointFn<
  IRealtimeRuleEndpointResponse
> = async ({ req, session }) => {
  const { projectId, ...args } = addRealtimeRuleEndpointSchema.parse(
    await req.json(),
  );
  const project = await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  const rule = await addRealtimeRule({
    projectId,
    groupId: project.orgId,
    args,
    ...session.getBy(),
  });
  return { rule };
};
