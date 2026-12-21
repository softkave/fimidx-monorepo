import {
  AddRealtimeKeyEndpointArgs,
  AddRealtimeRuleEndpointArgs,
  DeleteRealtimeKeyEndpointArgs,
  DeleteRealtimeRuleEndpointArgs,
  IGetRealtimeKeysEndpointResponse,
  IGetRealtimeRulesEndpointResponse,
  IRealtimeKeyEndpointResponse,
  IRealtimeRuleEndpointResponse,
  UpdateRealtimeKeyEndpointArgs,
  UpdateRealtimeRuleEndpointArgs,
} from "fimidx-core/definitions/realtimeApi";
import useSWR from "swr";
import { kApiRealtimeKeys } from "./apikeys";
import { handleResponse } from "./utils";

async function send<T>(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, body: JSON.stringify(body) });
  return await handleResponse<T>(res);
}

export const kRealtimeSWRKeys = {
  getKeys: (projectId: string) =>
    [kApiRealtimeKeys.getKeys(), { projectId }] as const,
  getRules: (projectId: string) =>
    [kApiRealtimeKeys.getRules(), { projectId }] as const,
};

export function useGetRealtimeKeys(projectId: string) {
  return useSWR(kRealtimeSWRKeys.getKeys(projectId), ([url, args]) =>
    send<IGetRealtimeKeysEndpointResponse>(url, "POST", args),
  );
}

export function useGetRealtimeRules(projectId: string) {
  return useSWR(kRealtimeSWRKeys.getRules(projectId), ([url, args]) =>
    send<IGetRealtimeRulesEndpointResponse>(url, "POST", args),
  );
}

export function addRealtimeKey(args: AddRealtimeKeyEndpointArgs) {
  return send<IRealtimeKeyEndpointResponse>(
    kApiRealtimeKeys.keys(),
    "POST",
    args,
  );
}

export function updateRealtimeKey(args: UpdateRealtimeKeyEndpointArgs) {
  return send<IRealtimeKeyEndpointResponse>(
    kApiRealtimeKeys.updateKey(),
    "POST",
    args,
  );
}

export function deleteRealtimeKey(args: DeleteRealtimeKeyEndpointArgs) {
  return send<unknown>(kApiRealtimeKeys.keys(), "DELETE", args);
}

export function addRealtimeRule(args: AddRealtimeRuleEndpointArgs) {
  return send<IRealtimeRuleEndpointResponse>(
    kApiRealtimeKeys.rules(),
    "POST",
    args,
  );
}

export function updateRealtimeRule(args: UpdateRealtimeRuleEndpointArgs) {
  return send<IRealtimeRuleEndpointResponse>(
    kApiRealtimeKeys.updateRule(),
    "POST",
    args,
  );
}

export function deleteRealtimeRule(args: DeleteRealtimeRuleEndpointArgs) {
  return send<unknown>(kApiRealtimeKeys.rules(), "DELETE", args);
}
