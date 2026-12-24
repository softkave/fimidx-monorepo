import {
  type IRealtimeGrant,
  type IRealtimeKey,
  type IRealtimeRuleSettings,
  kRealtimeGrantOps,
  type RealtimeGrantOp,
} from "../definitions/realtime.js";
import { grantAllows, isValidRoomName, selectRuleForRoom } from "./rooms.js";

export type RealtimeRoomDenyReason =
  | "invalid_room"
  | "no_rule"
  | "no_grant"
  | "op_disabled"
  | "origin_not_allowed";

export type RealtimeRoomDecision<TRule> =
  | { ok: true; rule: TRule }
  | { ok: false; reason: RealtimeRoomDenyReason };

/**
 * Every room operation needs a matching rule (project policy) and a matching
 * token grant (end-user policy), and the rule must enable the operation.
 * Unmatched rooms are denied.
 */
export function authorizeRoomOp<
  TRule extends IRealtimeRuleSettings & { pattern: string },
>(params: {
  rules: readonly TRule[];
  grants: readonly IRealtimeGrant[];
  room: string;
  op: RealtimeGrantOp;
  /** Origin of the connection, if any; checked against the rule's policy. */
  origin?: string | null;
}): RealtimeRoomDecision<TRule> {
  const { rules, grants, room, op } = params;
  if (!isValidRoomName(room)) {
    return { ok: false, reason: "invalid_room" };
  }

  const rule = selectRuleForRoom(rules, room);
  if (!rule) {
    return { ok: false, reason: "no_rule" };
  }

  if (!grantAllows(grants, room, op)) {
    return { ok: false, reason: "no_grant" };
  }

  if (!ruleEnablesOp(rule, op)) {
    return { ok: false, reason: "op_disabled" };
  }

  // Origin-less clients were already admitted by the key's `allowNoOrigin`;
  // origin lists only constrain browsers.
  if (
    rule.allowedOrigins &&
    params.origin &&
    !originListAllows(rule.allowedOrigins, params.origin)
  ) {
    return { ok: false, reason: "origin_not_allowed" };
  }

  return { ok: true, rule };
}

export function ruleEnablesOp(rule: IRealtimeRuleSettings, op: RealtimeGrantOp) {
  switch (op) {
    case kRealtimeGrantOps.subscribe:
      return true;
    case kRealtimeGrantOps.publish:
      return rule.clientPublish;
    case kRealtimeGrantOps.presence:
      return rule.presence && !rule.broadcastOnly;
    case kRealtimeGrantOps.history:
      return rule.history !== null;
    default:
      return false;
  }
}

/**
 * Project-level origin policy for a connection. Browsers always send Origin;
 * clients without one (servers, native apps) need `allowNoOrigin`.
 */
export function isOriginAllowedForKey(
  key: Pick<IRealtimeKey, "allowedOrigins" | "allowNoOrigin">,
  origin: string | null | undefined
) {
  if (!origin) {
    return key.allowNoOrigin;
  }

  return originListAllows(key.allowedOrigins, origin);
}

function originListAllows(
  allowed: readonly string[],
  origin: string | null | undefined
) {
  if (!origin) {
    return false;
  }

  const normalized = normalizeOrigin(origin);
  return allowed.some((entry) => normalizeOrigin(entry) === normalized);
}

/** Lowercases scheme and host and drops default ports. */
export function normalizeOrigin(origin: string) {
  try {
    const url = new URL(origin);
    if (url.origin === "null") {
      return origin;
    }

    return url.origin;
  } catch {
    return origin;
  }
}

/**
 * Pre-auth origin check on upgrade when the project is known (`?pid=`): accept
 * if any active key in the project allows the origin. The authoritative check
 * runs after auth against the verifying key.
 */
export function isOriginAllowedForAnyKey(
  keys: readonly Pick<IRealtimeKey, "allowedOrigins" | "allowNoOrigin">[],
  origin: string | null | undefined
) {
  return keys.some((key) => isOriginAllowedForKey(key, origin));
}
