import type { IRealtimeRuleSettings } from "../definitions/realtime.js";

/**
 * Webhook events are appended to one Redis stream by the same atomic scripts
 * that change membership or publish, so a crashed node's cleanup still
 * produces `member.left` and `room.vacated`. A separate worker reads the
 * stream through a consumer group and makes the HTTP calls; socket nodes
 * never do.
 */

export const kRealtimeWebhookGroup = "webhooks";
/** Approximate cap; a worker that's down longer than this loses the oldest. */
export const kRealtimeWebhookStreamMaxLen = 50_000;
/** `client.event` payloads over this are sent as `data: null, truncated: true`. */
export const kRealtimeWebhookMaxDataBytes = 32 * 1024;

export type RealtimeWebhookEventType = NonNullable<
  IRealtimeRuleSettings["webhookEvents"]
>[number];

/**
 * Lua helpers shared by the membership and publish scripts. `data` is
 * already-encoded JSON.
 */
export const kWebhookLuaHelpers = `
local function whEmit(stream, typ, rule, project, room, nowMs, data)
  redis.call("XADD", stream, "MAXLEN", "~", ${kRealtimeWebhookStreamMaxLen}, "*",
    "t", typ, "rule", rule, "p", project, "r", room, "ts", nowMs, "d", data)
end
local function whJoined(stream, v, n, nowMs)
  if not v.wf or v.wf == "" then return end
  if n == 1 and string.find(v.wf, "o", 1, true) then
    whEmit(stream, "room.occupied", v.wr, v.p, v.r, nowMs, '{"connections":1}')
  end
  if string.find(v.wf, "j", 1, true) then
    whEmit(stream, "member.joined", v.wr, v.p, v.r, nowMs, v.wd)
  end
end
local function whLeft(stream, v, n, nowMs)
  if not v.wf or v.wf == "" then return end
  if string.find(v.wf, "l", 1, true) then
    whEmit(stream, "member.left", v.wr, v.p, v.r, nowMs, v.wd)
  end
  if n <= 0 and string.find(v.wf, "v", 1, true) then
    whEmit(stream, "room.vacated", v.wr, v.p, v.r, nowMs, '{"connections":0}')
  end
end`;

/** What a connection's membership record carries so any script can emit. */
export interface RealtimeWebhookMembership {
  ruleId: string;
  /** j = member.joined, l = member.left, o = room.occupied, v = room.vacated. */
  flags: string;
  /** The `member.*` payload, already JSON encoded. */
  data: string;
}

const kMemberFlags: Record<string, string> = {
  "member.joined": "j",
  "member.left": "l",
  "room.occupied": "o",
  "room.vacated": "v",
};

/**
 * The membership webhook settings for one connection, or undefined when the
 * rule delivers nothing for membership (no URL, no matching events).
 */
export function webhookMembershipFor(
  rule: {
    id: string;
    webhookUrl: string | null;
    webhookEvents: string[];
    broadcastOnly: boolean;
  },
  member: {
    connectionId: string;
    sub: string;
    info?: unknown;
    meta?: unknown;
  }
): RealtimeWebhookMembership | undefined {
  if (!rule.webhookUrl) return undefined;
  let flags = "";
  for (const event of rule.webhookEvents) {
    const flag = kMemberFlags[event];
    if (!flag) continue;
    // Broadcast-only rooms have no per-member events.
    if (rule.broadcastOnly && (flag === "j" || flag === "l")) continue;
    flags += flag;
  }

  if (!flags) return undefined;
  return {
    ruleId: rule.id,
    flags,
    data: JSON.stringify({
      connectionId: member.connectionId,
      sub: member.sub,
      ...(member.info !== undefined ? { info: member.info } : {}),
      ...(member.meta !== undefined ? { meta: member.meta } : {}),
    }),
  };
}

export function wantsClientEventWebhook(rule: {
  webhookUrl: string | null;
  webhookEvents: string[];
}) {
  return Boolean(rule.webhookUrl) && rule.webhookEvents.includes("client.event");
}

/** One entry as stored in the webhook stream. */
export interface RealtimeWebhookEntry {
  /** The stream ID; stable across retries, so receivers dedupe on it. */
  id: string;
  type: string;
  ruleId: string;
  projectId: string;
  room: string;
  ts: number;
  data: unknown;
}

export function parseWebhookEntry(
  id: string,
  fields: string[]
): RealtimeWebhookEntry | null {
  const map: Record<string, string> = {};
  for (let i = 0; i + 1 < fields.length; i += 2) map[fields[i]] = fields[i + 1];
  if (!map.t || !map.p || !map.r || !map.rule) return null;
  let data: unknown = null;
  try {
    data = JSON.parse(map.d ?? "null");
  } catch {
    return null;
  }

  return {
    id,
    type: map.t,
    ruleId: map.rule,
    projectId: map.p,
    room: map.r,
    ts: Number(map.ts) || 0,
    data,
  };
}

export const kRealtimeWebhookHeaders = {
  deliveryId: "x-fimidx-delivery-id",
  attempt: "x-fimidx-delivery-attempt",
} as const;

/** The body one delivery POSTs. `id` equals the `x-fimidx-delivery-id` header. */
export interface RealtimeWebhookBody {
  id: string;
  events: Array<{
    /** Stable per event, even if it is delivered in several batches. */
    id: string;
    type: string;
    projectId: string;
    room: string;
    ts: number;
    data: unknown;
  }>;
}
