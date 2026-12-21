import {
  AddRealtimeKeyEndpointArgs,
  AddRealtimeRuleEndpointArgs,
  DeleteRealtimeKeyEndpointArgs,
  DeleteRealtimeRuleEndpointArgs,
  DeleteRealtimeSubjectEventsEndpointArgs,
  IDeleteRealtimeSubjectEventsEndpointResponse,
  IGetRealtimeHistoryEndpointResponse,
  IGetRealtimePresenceEndpointResponse,
  IGetRealtimeRoomsEndpointResponse,
  IGetRealtimeUsageEndpointResponse,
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

export const kRealtimeInspectorSWRKeys = {
  getRooms: (projectId: string, pattern?: string, cursor?: string) =>
    [kApiRealtimeKeys.getRooms(), { projectId, pattern, cursor }] as const,
  getPresence: (projectId: string, room: string) =>
    [kApiRealtimeKeys.getPresence(), { projectId, room }] as const,
  getHistory: (projectId: string, room: string) =>
    [kApiRealtimeKeys.getHistory(), { projectId, room }] as const,
  getUsage: (projectId: string, fromDay: string, toDay: string) =>
    [kApiRealtimeKeys.getUsage(), { projectId, fromDay, toDay }] as const,
};

const kInspectorRefreshMs = 5_000;
const kUsageRefreshMs = 30_000;

export function useGetRealtimeRooms(
  projectId: string,
  pattern?: string,
  cursor?: string,
) {
  return useSWR(
    kRealtimeInspectorSWRKeys.getRooms(projectId, pattern, cursor),
    ([url, args]) => send<IGetRealtimeRoomsEndpointResponse>(url, "POST", args),
    { refreshInterval: kInspectorRefreshMs },
  );
}

export function useGetRealtimePresence(projectId: string, room: string) {
  return useSWR(
    kRealtimeInspectorSWRKeys.getPresence(projectId, room),
    ([url, args]) =>
      send<IGetRealtimePresenceEndpointResponse>(url, "POST", args),
    { refreshInterval: kInspectorRefreshMs, shouldRetryOnError: false },
  );
}

export function useGetRealtimeHistory(projectId: string, room: string) {
  return useSWR(
    kRealtimeInspectorSWRKeys.getHistory(projectId, room),
    ([url, args]) =>
      send<IGetRealtimeHistoryEndpointResponse>(url, "POST", args),
    { shouldRetryOnError: false },
  );
}

export function getRealtimeHistory(args: {
  projectId: string;
  room: string;
  before?: string;
  limit?: number;
}) {
  return send<IGetRealtimeHistoryEndpointResponse>(
    kApiRealtimeKeys.getHistory(),
    "POST",
    args,
  );
}

export function useGetRealtimeUsage(
  projectId: string,
  fromDay: string,
  toDay: string,
) {
  return useSWR(
    kRealtimeInspectorSWRKeys.getUsage(projectId, fromDay, toDay),
    ([url, args]) => send<IGetRealtimeUsageEndpointResponse>(url, "POST", args),
    { refreshInterval: kUsageRefreshMs },
  );
}

export function deleteRealtimeSubjectEvents(
  args: DeleteRealtimeSubjectEventsEndpointArgs,
) {
  return send<IDeleteRealtimeSubjectEventsEndpointResponse>(
    kApiRealtimeKeys.deleteSubjectEvents(),
    "POST",
    args,
  );
}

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
