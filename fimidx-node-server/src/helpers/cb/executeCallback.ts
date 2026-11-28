import axios, {AxiosError} from 'axios';
import {getObjModel} from 'fimidx-core/db/fimidx.mongo';
import {
  callbackMethodSchema,
  kCallbackFimidxHeaders,
} from 'fimidx-core/definitions/index';
import {kObjTags} from 'fimidx-core/definitions/obj';
import {
  addCallbackExecution,
  objToCallback,
  signCallbackRequest,
} from 'fimidx-core/serverHelpers/index';
import {kPromiseStore} from '../../ctx/promiseStore.js';
import {fimidxNodeWinstonLogger} from '../../utils/fimidxNodeloggers.js';
import {removeCallbackFromStore} from './removeCallbackFromStore.js';
import {runCallbackHttpInWorker} from './runCallbackHttpInWorker.js';

export async function executeCallback(params: {callbackId: string}) {
  const {callbackId} = params;
  const obj = await getObjModel()
    .findOne({
      id: callbackId,
      tag: kObjTags.callback,
      deletedAt: null,
    })
    .lean();

  if (!obj) {
    removeCallbackFromStore(callbackId);
    return;
  }

  const callback = objToCallback(obj);
  fimidxNodeWinstonLogger.info('Executing callback', {
    callbackId: callback.id,
  });

  const timestamp = new Date().toISOString();
  const method = callback.method;
  const body =
    callback.method === callbackMethodSchema.Values.GET
      ? undefined
      : callback.requestBody ?? undefined;

  const signature = callback.signingSecret
    ? signCallbackRequest({
        signingSecret: callback.signingSecret,
        timestamp,
        method,
        url: callback.url,
        body: body ?? null,
      })
    : undefined;

  const headers: Record<string, string | undefined> = {
    ...(callback.requestHeaders ?? {}),
    [kCallbackFimidxHeaders.callbackId]: callback.id,
    [kCallbackFimidxHeaders.lastExecutedAt]: callback.lastExecutedAt
      ? new Date(callback.lastExecutedAt).toISOString()
      : undefined,
    [kCallbackFimidxHeaders.lastSuccessAt]: callback.lastSuccessAt
      ? new Date(callback.lastSuccessAt).toISOString()
      : undefined,
    [kCallbackFimidxHeaders.lastErrorAt]: callback.lastErrorAt
      ? new Date(callback.lastErrorAt).toISOString()
      : undefined,
    [kCallbackFimidxHeaders.timestamp]: timestamp,
    [kCallbackFimidxHeaders.signature]: signature,
  };

  try {
    let responseStatus: number;
    let responseHeaders: Record<string, string>;
    let responseData: unknown;

    try {
      const workerResult = await runCallbackHttpInWorker({
        method,
        url: callback.url,
        data: body,
        headers,
        timeoutMs: callback.requestTimeoutMs ?? 30_000,
      });
      responseStatus = workerResult.status;
      responseHeaders = workerResult.headers;
      responseData = workerResult.data;
    } catch (workerError) {
      if (
        workerError instanceof Error &&
        workerError.message.includes('Callback request timed out')
      ) {
        throw workerError;
      }
      // Fallback to in-process axios if worker fails to start.
      fimidxNodeWinstonLogger.warn(
        'Callback HTTP worker failed; falling back to in-process',
        {
          callbackId,
          error:
            workerError instanceof Error
              ? workerError.message
              : String(workerError),
        },
      );
      const response = await axios({
        method,
        url: callback.url,
        data: body,
        headers,
        timeout: callback.requestTimeoutMs ?? 30_000,
      });
      responseStatus = response.status;
      responseHeaders = Object.fromEntries(
        Object.entries(response.headers).map(([key, value]) => [
          key,
          value as string,
        ]),
      );
      responseData = response.data;
    }

    kPromiseStore.callAndForget(async () => {
      await addCallbackExecution({
        projectId: callback.projectId,
        groupId: callback.groupId,
        callbackId,
        error: null,
        responseHeaders,
        responseBody:
          typeof responseData === 'string'
            ? responseData
            : JSON.stringify(responseData),
        responseStatusCode: responseStatus,
        executedAt: new Date(),
        clientTokenId: callback.createdBy,
      });
    });
  } catch (error) {
    kPromiseStore.callAndForget(async () => {
      const axiosError = error as AxiosError;
      if (axiosError.response) {
        await addCallbackExecution({
          projectId: callback.projectId,
          groupId: callback.groupId,
          callbackId,
          error: axiosError.message,
          responseHeaders: Object.fromEntries(
            Object.entries(axiosError.response.headers).map(([key, value]) => [
              key,
              value as string,
            ]),
          ),
          responseBody: axiosError.response.data
            ? String(axiosError.response.data)
            : null,
          executedAt: new Date(),
          clientTokenId: callback.createdBy,
          responseStatusCode: axiosError.response.status,
        });
      } else {
        await addCallbackExecution({
          projectId: callback.projectId,
          groupId: callback.groupId,
          callbackId,
          error: error instanceof Error ? error.message : String(error),
          responseHeaders: null,
          responseBody: null,
          responseStatusCode: null,
          executedAt: new Date(),
          clientTokenId: callback.createdBy,
        });
      }
    });
  }
}
