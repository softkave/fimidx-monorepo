import {
  AddCallbackEndpointArgs,
  DeleteCallbacksEndpointArgs,
  GetCallbackExecutionsEndpointArgs,
  GetCallbacksEndpointArgs,
  IAddCallbackEndpointResponse,
  IGetCallbackExecutionsEndpointResponse,
  IGetCallbacksEndpointResponse,
  IUpdateCallbacksEndpointResponse,
  UpdateCallbacksEndpointArgs,
} from "fimidx-core/definitions/callback";
import useSWR from "swr";
import { kCallbackSWRKeys } from "./swrkeys";
import { handleResponse } from "./utils";

export async function getCallbacks(
  key: ReturnType<typeof kCallbackSWRKeys.getCallbacks>
) {
  const [url, args] = key;
  const res = await fetch(url, {
    method: "POST",
    body: JSON.stringify(args),
  });
  return await handleResponse<IGetCallbacksEndpointResponse>(res);
}

export function useGetCallbacks(opts: GetCallbacksEndpointArgs) {
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    kCallbackSWRKeys.getCallbacks(opts),
    getCallbacks,
    { keepPreviousData: true }
  );
  return { data, error, isLoading, isValidating, mutate };
}

export async function addCallback(args: AddCallbackEndpointArgs) {
  const res = await fetch(kCallbackSWRKeys.addCallback(), {
    method: "POST",
    body: JSON.stringify(args),
  });
  return await handleResponse<IAddCallbackEndpointResponse>(res);
}

export async function updateCallback(
  callbackId: string,
  args: UpdateCallbacksEndpointArgs
) {
  const res = await fetch(kCallbackSWRKeys.updateCallback(callbackId), {
    method: "PATCH",
    body: JSON.stringify(args),
  });
  return await handleResponse<IUpdateCallbacksEndpointResponse>(res);
}

export async function deleteCallbacks(args: DeleteCallbacksEndpointArgs) {
  const res = await fetch(kCallbackSWRKeys.deleteCallback(), {
    method: "DELETE",
    body: JSON.stringify(args),
  });
  return await handleResponse<{ success?: boolean }>(res);
}

export async function getCallbackExecutions(
  key: ReturnType<typeof kCallbackSWRKeys.getCallbackExecutions>
) {
  const [url, args] = key;
  const res = await fetch(url, {
    method: "POST",
    body: JSON.stringify(args),
  });
  return await handleResponse<IGetCallbackExecutionsEndpointResponse>(res);
}

export function useGetCallbackExecutions(
  opts: GetCallbackExecutionsEndpointArgs | null
) {
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    opts ? kCallbackSWRKeys.getCallbackExecutions(opts) : null,
    getCallbackExecutions,
    { keepPreviousData: true }
  );
  return { data, error, isLoading, isValidating, mutate };
}
