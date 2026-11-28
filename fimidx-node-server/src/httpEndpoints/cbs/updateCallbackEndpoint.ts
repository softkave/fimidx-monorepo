import {Request, Response} from 'express';
import {
  updateCallbacksSchema,
  type ICallback,
} from 'fimidx-core/definitions/callback';
import {updateCallbacks} from 'fimidx-core/serverHelpers/index';
import {z} from 'zod';
import {addCallbackToStore} from '../../helpers/cb/addCallbackToStore.js';
import {removeCallbackFromStore} from '../../helpers/cb/removeCallbackFromStore.js';
import {IHttpOutgoingSuccessResponse} from '../../types/http.js';

const updateCallbackHttpEndpointSchema = updateCallbacksSchema.extend({
  by: z.string(),
  byType: z.string(),
});

function updateNeedsStoreRefresh(update: {
  timeout?: unknown;
  intervalFrom?: unknown;
  intervalMs?: unknown;
}): boolean {
  return (
    update.timeout !== undefined ||
    update.intervalFrom !== undefined ||
    update.intervalMs !== undefined
  );
}

export async function updateCallbackEndpointImpl(params: {
  query: z.infer<typeof updateCallbacksSchema>['query'];
  update: z.infer<typeof updateCallbacksSchema>['update'];
  by: string;
  byType: string;
}): Promise<{callback: ICallback | null}> {
  const {callback} = await updateCallbacks({
    args: {
      query: params.query,
      update: params.update,
    },
    by: params.by,
    byType: params.byType,
  });

  if (callback && updateNeedsStoreRefresh(params.update)) {
    removeCallbackFromStore(callback.id);
    addCallbackToStore({
      id: callback.id,
      timeoutDate: callback.timeout ? new Date(callback.timeout) : undefined,
      intervalFrom: callback.intervalFrom
        ? new Date(callback.intervalFrom)
        : undefined,
      intervalMs: callback.intervalMs,
    });
  }

  return {callback};
}

export async function updateCallbackEndpoint(req: Request, res: Response) {
  const input = updateCallbackHttpEndpointSchema.parse(req.body);

  const {callback} = await updateCallbackEndpointImpl({
    query: input.query,
    update: input.update,
    by: input.by,
    byType: input.byType,
  });

  const response: IHttpOutgoingSuccessResponse & {callback: ICallback | null} =
    {
      type: 'success',
      callback,
    };

  res.status(200).send(response);
}
