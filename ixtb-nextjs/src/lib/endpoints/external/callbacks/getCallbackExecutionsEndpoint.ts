import { kOwnServerErrorCodes, OwnServerError } from "fimidx-core/common/error";
import {
  getCallbackExecutionsSchema,
  IGetCallbackExecutionsEndpointResponse,
  kFimidxPermissions,
} from "fimidx-core/definitions/index";
import {
  getCallbackById,
  getCallbackExecutions,
} from "fimidx-core/serverHelpers/index";
import { checkPermissionForClientTokenOrUser } from "../../../serverHelpers/permissions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";

export const getCallbackExecutionsEndpoint: NextMaybeAuthenticatedEndpointFn<
  IGetCallbackExecutionsEndpointResponse
> = async (params) => {
  const {
    req,
    session: { clientToken, userId },
  } = params;

  const input = getCallbackExecutionsSchema.parse(await req.json());

  const callback = await getCallbackById({ callbackId: input.callbackId });
  if (!callback) {
    throw new OwnServerError("Callback not found", kOwnServerErrorCodes.NotFound);
  }

  await checkPermissionForClientTokenOrUser({
    userId,
    clientToken,
    projectId: callback.projectId,
    action: kFimidxPermissions.callback.read,
  });

  const { executions, hasMore, page, limit } = await getCallbackExecutions({
    args: input,
    projectId: callback.projectId,
  });

  return {
    executions,
    hasMore,
    page,
    limit,
  };
};
