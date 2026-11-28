import {
  deleteCallbacksSchema,
  kFimidxPermissions,
} from "fimidx-core/definitions/index";
import { callNodeServerDeleteCallbacks } from "../../../serverHelpers/nodeServerCallbacks";
import { checkPermissionForClientTokenOrUser } from "../../../serverHelpers/permissions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { sanitizeDeleteCallbacksInput } from "../../utils/sanitizeKId0";

export const deleteCallbacksEndpoint: NextMaybeAuthenticatedEndpointFn<
  void
> = async (params) => {
  const {
    req,
    session: { clientToken, userId, getBy },
  } = params;

  const input = deleteCallbacksSchema.parse(await req.json());
  sanitizeDeleteCallbacksInput(input);

  await checkPermissionForClientTokenOrUser({
    userId,
    clientToken,
    projectId: input.query.projectId,
    action: kFimidxPermissions.callback.delete,
  });

  const { by } = getBy();
  await callNodeServerDeleteCallbacks({
    ...input,
    clientTokenId: by,
  });
};
