import assert from "assert";
import { kOwnServerErrorCodes, OwnServerError } from "fimidx-core/common/error";
import { getProjectById } from "fimidx-core/serverHelpers/index";
import { checkPermissionForClientTokenOrUser } from "../../../serverHelpers/permissions";
import type { IMaybeAuthenticatedRequest } from "../../../serverHelpers/wrapAuthenticated";

/** Checks `action` on the project and returns it, for its `orgId`. */
export async function authorizeRealtimeProject(params: {
  projectId: string;
  action: string;
  session: Pick<IMaybeAuthenticatedRequest, "userId" | "clientToken">;
}) {
  const { projectId, action, session } = params;
  await checkPermissionForClientTokenOrUser({
    userId: session.userId,
    clientToken: session.clientToken,
    projectId,
    action,
  });

  const project = await getProjectById({ id: projectId });
  assert.ok(
    project,
    new OwnServerError("Project not found", kOwnServerErrorCodes.NotFound),
  );
  return project;
}
