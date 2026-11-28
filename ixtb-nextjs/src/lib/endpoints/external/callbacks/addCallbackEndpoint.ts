import assert from "assert";
import { kOwnServerErrorCodes, OwnServerError } from "fimidx-core/common/error";
import {
  AddCallbackEndpointArgs,
  addCallbackSchema,
  IAddCallbackEndpointResponse,
  kFimidxPermissions,
} from "fimidx-core/definitions/index";
import { getProjectById } from "fimidx-core/serverHelpers/index";
import { callNodeServerAddCallback } from "../../../serverHelpers/nodeServerCallbacks";
import { checkPermissionForClientTokenOrUser } from "../../../serverHelpers/permissions";
import { NextMaybeAuthenticatedEndpointFn } from "../../types";
import { sanitizeAddCallbackInput } from "../../utils/sanitizeKId0";
import { v7 as uuidv7 } from "uuid";

export const addCallbackEndpoint: NextMaybeAuthenticatedEndpointFn<
  IAddCallbackEndpointResponse
> = async (params) => {
  const {
    req,
    session: { clientToken, userId, getBy },
  } = params;

  const input = addCallbackSchema.parse(await req.json());
  sanitizeAddCallbackInput(input);

  await checkPermissionForClientTokenOrUser({
    userId,
    clientToken,
    projectId: input.projectId,
    action: kFimidxPermissions.callback.mutate,
  });

  const project = await getProjectById({ id: input.projectId });
  assert.ok(
    project,
    new OwnServerError("Project not found", kOwnServerErrorCodes.NotFound)
  );

  const { by } = getBy();
  const idempotencyKey =
    input.idempotencyKey ?? `__fimidx_generated_${uuidv7()}_${Date.now()}`;
  const item: AddCallbackEndpointArgs = {
    ...input,
    idempotencyKey,
  };
  const callback = await callNodeServerAddCallback({
    item,
    groupId: project.orgId,
    clientTokenId: by,
  });

  return { callback };
};
