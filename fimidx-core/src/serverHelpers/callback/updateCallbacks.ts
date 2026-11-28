import type { UpdateCallbacksEndpointArgs } from "../../definitions/callback.js";
import { kObjTags } from "../../definitions/obj.js";
import type { IObjStorage } from "../../storage/types.js";
import { updateManyObjs } from "../obj/updateObjs.js";
import { generateCallbackSigningSecret } from "./callbackSignature.js";
import { getCallbacksObjQuery } from "./getCallbacks.js";
import { objToCallback } from "./objToCallback.js";

export async function updateCallbacks(params: {
  args: UpdateCallbacksEndpointArgs;
  by: string;
  byType: string;
  storage?: IObjStorage;
}) {
  const { args, by, byType, storage } = params;
  const { update } = args;

  const objQuery = getCallbacksObjQuery({
    args: { query: args.query },
  });
  const { getManyObjs } = await import("../obj/getObjs.js");
  const result = await getManyObjs({
    objQuery,
    tag: kObjTags.callback,
    limit: 1,
    storage,
  });
  if (!result.objs.length) {
    return { callback: null };
  }

  const existingObj = result.objs[0];
  const existing = existingObj.objRecord;

  const updateObj: Record<string, unknown> = { ...existing };

  if (update.name !== undefined) updateObj.name = update.name;
  if (update.description !== undefined)
    updateObj.description = update.description;
  if (update.url !== undefined) updateObj.url = update.url;
  if (update.method !== undefined) updateObj.method = update.method;
  if (update.requestHeaders !== undefined)
    updateObj.requestHeaders = update.requestHeaders;
  if (update.requestBody !== undefined)
    updateObj.requestBody = update.requestBody;
  if (update.timeout !== undefined) {
    updateObj.timeout =
      update.timeout === null ? null : new Date(update.timeout);
  }
  if (update.requestTimeoutMs !== undefined) {
    updateObj.requestTimeoutMs = update.requestTimeoutMs;
  }
  if (update.intervalFrom !== undefined) {
    updateObj.intervalFrom =
      update.intervalFrom === null ? null : new Date(update.intervalFrom);
  }
  if (update.intervalMs !== undefined) {
    updateObj.intervalMs = update.intervalMs;
  }
  const rotatedSigningSecret = update.rotateSigningSecret
    ? generateCallbackSigningSecret()
    : undefined;
  if (rotatedSigningSecret) updateObj.signingSecret = rotatedSigningSecret;

  await updateManyObjs({
    objQuery,
    tag: kObjTags.callback,
    by,
    byType,
    update: updateObj,
    count: 1,
    storage,
  });

  const refreshed = await getManyObjs({
    objQuery,
    tag: kObjTags.callback,
    limit: 1,
    storage,
  });

  return {
    callback: refreshed.objs[0]
      ? {
          ...objToCallback(refreshed.objs[0]),
          ...(rotatedSigningSecret
            ? { signingSecret: rotatedSigningSecret }
            : {}),
        }
      : null,
  };
}
