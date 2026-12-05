import { tryParseJson } from "../../common/other.js";
import type { ICallbackExecutionObjRecord } from "../../definitions/callback.js";
import { kObjTags } from "../../definitions/obj.js";
import { kByTypes } from "../../definitions/other.js";
import type { IObjStorage } from "../../storage/types.js";
import { createStorage, getDefaultStorageType } from "../../storage/config.js";
import { setManyObjs } from "../obj/setObjs.js";

export async function addCallbackExecution(params: {
  executionId?: string;
  projectId: string;
  groupId: string;
  callbackId: string;
  error: string | null;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  responseStatusCode: number | null;
  executedAt: number | Date;
  clientTokenId: string;
  storage?: IObjStorage;
}) {
  const {
    executionId,
    projectId,
    groupId,
    callbackId,
    error,
    responseHeaders,
    responseBody,
    responseStatusCode,
    executedAt,
    clientTokenId,
    storage,
  } = params;

  const responseContentType =
    responseHeaders?.["content-type"]?.toLowerCase() ||
    responseHeaders?.["Content-Type"]?.toLowerCase();
  const isJsonResponse =
    responseContentType?.includes("application/json") ||
    responseContentType?.includes("text/json");

  const objRecord: ICallbackExecutionObjRecord = {
    ...(executionId ? { executionId } : {}),
    callbackId,
    error,
    responseHeaders,
    responseBodyRaw: responseBody,
    responseBodyJson: isJsonResponse ? tryParseJson(responseBody) : null,
    responseStatusCode,
    executedAt,
  };

  await setManyObjs({
    by: clientTokenId,
    byType: kByTypes.clientToken,
    groupId,
    tag: kObjTags.callbackExecution,
    input: {
      projectId,
      items: [objRecord],
    },
    storage,
  });

  const executedAtDate =
    executedAt instanceof Date ? executedAt : new Date(executedAt);
  const isSuccess = error === null;
  const objQuery = {
    and: [
        {
          metaQuery: {
            id: { eq: callbackId },
            projectId: { eq: projectId },
          },
        },
    ],
  };
  const statsStorage =
    storage ?? createStorage({ type: getDefaultStorageType() });
  if (!statsStorage.incrementRecordFields) {
    throw new Error("Storage does not support atomic callback stat updates");
  }
  await statsStorage.incrementRecordFields({
    query: objQuery,
    tag: kObjTags.callback,
    by: clientTokenId,
    byType: kByTypes.clientToken,
    increments: {
      executionCount: 1,
      successCount: isSuccess ? 1 : 0,
      errorCount: isSuccess ? 0 : 1,
    },
    set: {
      lastExecutedAt: executedAtDate,
      ...(isSuccess ? { lastSuccessAt: executedAtDate } : { lastErrorAt: executedAtDate }),
    },
  });
}
