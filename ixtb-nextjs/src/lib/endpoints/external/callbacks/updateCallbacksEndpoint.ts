import {
  IUpdateCallbacksEndpointResponse,
  kFimidxPermissions,
  updateCallbacksSchema,
} from "fimidx-core/definitions/index";
import { callNodeServerUpdateCallback } from "../../../serverHelpers/nodeServerCallbacks";
import { checkPermissionForClientTokenOrUser } from "../../../serverHelpers/permissions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { sanitizeUpdateCallbacksInput } from "../../utils/sanitizeKId0";

export const updateCallbacksEndpoint: NextMaybeAuthenticatedEndpointFn<
  IUpdateCallbacksEndpointResponse
> = async (params) => {
  const {
    req,
    session: { getBy, clientToken, userId },
    ctx,
  } = params;

  const input = updateCallbacksSchema.parse(await req.json());
  const routeParams = await ctx.params;
  const callbackId = routeParams?.callbackId as string | undefined;
  if (callbackId && !input.query.id) {
    input.query.id = { eq: callbackId };
  }
  sanitizeUpdateCallbacksInput(input);

  await checkPermissionForClientTokenOrUser({
    userId,
    clientToken,
    projectId: input.query.projectId,
    action: kFimidxPermissions.callback.mutate,
  });

  const { by, byType } = getBy();
  const result = await callNodeServerUpdateCallback({
    ...input,
    by,
    byType,
  });

  return {
    success: true,
    callback: result.callback ?? undefined,
  };
};
