import {
  AddCallbackEndpointArgs,
  ICallback,
} from 'fimidx-core/definitions/callback';
import {AnyFn} from 'softkave-js-utils';

export interface ICallbackStoreItem {
  id: string;
  /** Packed one-shot due time (ms since epoch). */
  dueAtMs?: number;
  /** @deprecated Prefer timeout packing via dueAtMs. */
  timeoutHandle?: NodeJS.Timeout;
  intervalHandle?: NodeJS.Timeout;
  /** Deferred start when intervalFrom is in the future; cleared on remove. */
  deferredStartHandle?: NodeJS.Timeout;
}


export type ICallbackStore = Record<string, ICallbackStoreItem>;

export const kCallbackStore: ICallbackStore = {};
export const kAddCallbackQueue: Array<{
  groupId: string;
  clientTokenId: string;
  item: AddCallbackEndpointArgs;
  resolve: AnyFn<[ICallback]>;
  reject: AnyFn<[unknown]>;
  fimidxIdempotencyKey: string;
}> = [];
