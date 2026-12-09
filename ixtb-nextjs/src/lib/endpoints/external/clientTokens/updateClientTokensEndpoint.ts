import {
  UpdateClientTokensEndpointResponse,
  updateClientTokensSchema,
} from "fimidx-core/definitions/clientToken";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { kId0 } from "fimidx-core/definitions/system";
import {
  getClientTokens,
  updateClientTokens,
} from "fimidx-core/serverHelpers/index";
import { checkPermissionForClientTokenOrUser } from "../../../serverHelpers/permissions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { sanitizeUpdateClientTokensInput } from "../../utils/sanitizeKId0";
import { OwnServerError, kOwnServerErrorCodes } from "fimidx-core/common/error";

export const updateClientTokensEndpoint: NextMaybeAuthenticatedEndpointFn<
  UpdateClientTokensEndpointResponse
> = async (params) => {
  const {
    req,
    session: { getBy, clientToken: sessionClientToken, userId },
  } = params;

  const input = updateClientTokensSchema.parse(await req.json());
  sanitizeUpdateClientTokensInput(input);
  const projectId = input.query.projectId ?? kId0;
  const groupId = input.query.groupId;
  input.query.projectId = projectId;

  let allowed = false;
  try {
    await checkPermissionForClientTokenOrUser({
      userId,
      clientToken: sessionClientToken,
      groupId,
      projectId,
      action: kFimidxPermissions.clientToken.mutate,
    });
    allowed = true;
  } catch {
    // fall through to per-token filter
  }

  if (allowed) {
    await updateClientTokens({
      args: input,
      by: getBy().by,
      byType: getBy().byType,
    });
    return { success: true };
  }

  const { clientTokens } = await getClientTokens({
    args: { query: input.query, limit: 1000 },
  });
  const results = await Promise.all(
    clientTokens.map(async (token) => {
      try {
        await checkPermissionForClientTokenOrUser({
          userId,
          clientToken: sessionClientToken,
          groupId: token.groupId,
          projectId: token.projectId,
          action: kFimidxPermissions.clientToken.mutate,
        });
        return token.id;
      } catch {
        return null;
      }
    })
  );
  const allowedIds = results.filter((id): id is string => id != null);
  if (allowedIds.length > 0) {
    await updateClientTokens({
      args: {
        query: { projectId, groupId, id: { in: allowedIds } },
        update: input.update,
        updateMany: true,
      },
      by: getBy().by,
      byType: getBy().byType,
    });
  } else if (allowedIds.length === 0 && clientTokens.length > 0) {
    throw new OwnServerError(
      "No client tokens found with permission to update",
      kOwnServerErrorCodes.Forbidden
    );
  }

  return { success: true };
};
