import {
  type IRealtimeTokenClaims,
  kRealtimeCloseCodes,
  kRealtimeLimits,
  type RealtimeGrantOp,
} from "../definitions/realtime.js";
import { authorizeRoomOp, isOriginAllowedForKey } from "./authorize.js";
import type { RealtimePolicyCache } from "./policyCache.js";
import { isRoomRevoked, type RealtimeRevocations } from "./revocations.js";

export interface RealtimeConnectionIdentity {
  claims: IRealtimeTokenClaims;
  kid: string;
  origin?: string | null;
}

export type RealtimeAccessResult =
  | { close: { code: number; reason: string } }
  | {
      close?: undefined;
      /** Joined rooms the connection must leave, with the reason. */
      leave: { room: string; reason: string }[];
    };

/**
 * Re-evaluates a live connection against current policy: token expiry, key
 * status, project origin, revocations and each joined room's rule and grant.
 * Run on policy invalidation, revocation broadcasts, Redis reconnect and at
 * least every 30 seconds. Policy or Redis failures close with 1012 so clients
 * reconnect and re-authenticate rather than keep stale access.
 */
export async function evaluateConnectionAccess(params: {
  identity: RealtimeConnectionIdentity;
  rooms: Iterable<{ room: string; op?: RealtimeGrantOp }>;
  policy: RealtimePolicyCache;
  revocations: RealtimeRevocations;
  nowMs?: number;
}): Promise<RealtimeAccessResult> {
  const { identity, policy, revocations } = params;
  const { claims } = identity;
  const nowMs = params.nowMs ?? Date.now();

  if ((claims.exp + kRealtimeLimits.clockSkewSec) * 1000 <= nowMs) {
    return {
      close: { code: kRealtimeCloseCodes.tokenExpired, reason: "token expired" },
    };
  }

  let key;
  let rules;
  let revoked;
  try {
    [key, rules, revoked] = await Promise.all([
      policy.getActiveKey(claims.pid, identity.kid),
      policy.getRules(claims.pid),
      revocations.check({
        projectId: claims.pid,
        jti: claims.jti,
        sub: claims.sub,
        iat: claims.iat,
        nowMs,
      }),
    ]);
  } catch {
    return {
      close: {
        code: kRealtimeCloseCodes.serviceRestart,
        reason: "policy unavailable",
      },
    };
  }

  if (!key) {
    return {
      close: { code: kRealtimeCloseCodes.invalidToken, reason: "key disabled" },
    };
  }

  if (!isOriginAllowedForKey(key, identity.origin)) {
    return {
      close: { code: kRealtimeCloseCodes.forbidden, reason: "origin not allowed" },
    };
  }

  if (revoked.connection) {
    return { close: { code: kRealtimeCloseCodes.forbidden, reason: "revoked" } };
  }

  const leave: { room: string; reason: string }[] = [];
  for (const { room, op } of params.rooms) {
    if (isRoomRevoked(revoked, room)) {
      leave.push({ room, reason: "revoked" });
      continue;
    }

    const decision = authorizeRoomOp({
      rules,
      grants: claims.grants,
      room,
      op: op ?? "subscribe",
      origin: identity.origin,
    });
    if (!decision.ok) {
      leave.push({ room, reason: decision.reason });
    }
  }

  return { leave };
}
