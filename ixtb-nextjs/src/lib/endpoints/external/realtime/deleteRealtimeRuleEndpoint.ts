import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { deleteRealtimeRuleEndpointSchema } from "fimidx-core/definitions/realtimeApi";
import { deleteRealtimeRule } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { authorizeRealtimeProject } from "./authorizeRealtimeProject";

/** Members of rooms that no longer match any rule are removed on recheck. */
export const deleteRealtimeRuleEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async ({ req, session }) => {
  const { projectId, ruleId } = deleteRealtimeRuleEndpointSchema.parse(
    await req.json(),
  );
  await authorizeRealtimeProject({
    projectId,
    action: kFimidxPermissions.realtime.configure,
    session,
  });

  await deleteRealtimeRule({ projectId, ruleId, ...session.getBy() });
};
