import {
  GetClientTokensEndpointResponse,
  getClientTokensSchema,
} from "fimidx-core/definitions/clientToken";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { kId0 } from "fimidx-core/definitions/system";
import { getClientTokens } from "fimidx-core/serverHelpers/index";
import {
  checkPermissionForClientTokenOrUser,
  getOrgIdFromProjectId,
} from "../../../serverHelpers/permissions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { sanitizeGetClientTokensInput } from "../../utils/sanitizeKId0";

export const getClientTokensEndpoint: NextMaybeAuthenticatedEndpointFn<
  GetClientTokensEndpointResponse
> = async (params) => {
  const {
    req,
    session: { clientToken, userId },
  } = params;

  const body = await req.json();
  const input = getClientTokensSchema.parse(body);
  if (input.query?.projectId && !input.query.groupId) {
    input.query.groupId = await getOrgIdFromProjectId(input.query.projectId);
  }

  sanitizeGetClientTokensInput(input);

  const projectId = input.query.projectId ?? kId0;
  const groupId = input.query.groupId;
  input.query.projectId = projectId;
  await checkPermissionForClientTokenOrUser({
    clientToken,
    userId,
    groupId,
    projectId,
    action: kFimidxPermissions.clientToken.read,
  });
  if (input.includePermissions) {
    await checkPermissionForClientTokenOrUser({
      clientToken,
      userId,
      groupId,
      projectId,
      action: kFimidxPermissions.clientToken.readPermissions,
    });
  }

  const { clientTokens, page, limit, hasMore } = await getClientTokens({
    args: input,
  });

  const response: GetClientTokensEndpointResponse = {
    clientTokens,
    page,
    limit,
    hasMore,
  };

  return response;
};
