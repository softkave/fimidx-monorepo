/**
 * fimidx realtime wire protocol v1, mirrored from fimidx-core's
 * `definitions/realtime.ts` and `definitions/realtimeProtocol.ts`. The SDK is
 * published on its own, so it can't import those; fimidx-realtime's tests
 * check that the two stay identical.
 */

export const kRealtimeProtocol = 'fimidx.realtime.v1';
export const kRealtimeAudience = 'fimidx-realtime';

export const kRealtimeTokenLimits = {
  maxTokenLifetimeSec: 15 * 60,
  clockSkewSec: 30,
  maxGrants: 50,
  maxRoomNameLength: 200,
  maxRoomSegments: 16,
  maxSubLength: 200,
  maxJtiLength: 128,
} as const;

export const kRealtimeCloseCodes = {
  serviceRestart: 1012,
  tokenExpired: 4001,
  invalidToken: 4401,
  forbidden: 4403,
  roomClosed: 4404,
  conflict: 4409,
  payloadTooLarge: 4413,
  rateLimited: 4429,
  authTimeout: 4408,
  protocolError: 4400,
  appDefinedMin: 4500,
  appDefinedMax: 4999,
} as const;

/** Clients must not reconnect after these. */
export const kRealtimeTerminalCloseCodes: ReadonlySet<number> = new Set([
  kRealtimeCloseCodes.invalidToken,
  kRealtimeCloseCodes.forbidden,
  kRealtimeCloseCodes.roomClosed,
  kRealtimeCloseCodes.conflict,
  kRealtimeCloseCodes.payloadTooLarge,
  kRealtimeCloseCodes.protocolError,
]);

export function isRealtimeTerminalCloseCode(code: number) {
  return (
    kRealtimeTerminalCloseCodes.has(code) ||
    (code >= kRealtimeCloseCodes.appDefinedMin &&
      code <= kRealtimeCloseCodes.appDefinedMax)
  );
}

export const kRealtimeErrorCodes = {
  invalidFrame: 'invalid_frame',
  unauthenticated: 'unauthenticated',
  invalidToken: 'invalid_token',
  tokenExpired: 'token_expired',
  forbidden: 'forbidden',
  invalidRoom: 'invalid_room',
  notJoined: 'not_joined',
  roomLimit: 'room_limit',
  roomFull: 'room_full',
  payloadTooLarge: 'payload_too_large',
  rateLimited: 'rate_limited',
  quotaExceeded: 'quota_exceeded',
  publishConflict: 'publish_conflict',
  historyUnavailable: 'history_unavailable',
  unavailable: 'unavailable',
} as const;

export type RealtimeErrorCode =
  (typeof kRealtimeErrorCodes)[keyof typeof kRealtimeErrorCodes];

export const kRealtimeGrantOps = {
  subscribe: 'subscribe',
  publish: 'publish',
  presence: 'presence',
  history: 'history',
} as const;

export type RealtimeGrantOp =
  (typeof kRealtimeGrantOps)[keyof typeof kRealtimeGrantOps];

/** Room names: colon-delimited segments of word chars, dots and dashes. */
export const kRealtimeRoomNameRegex = /^[\w.-]+(:[\w.-]+)*$/;
/** Grant patterns additionally allow `*` as a whole single segment. */
export const kRealtimeRoomPatternRegex = /^([\w.-]+|\*)(:([\w.-]+|\*))*$/;

export interface RealtimeGrant {
  /** Room pattern, e.g. `post:123` or `post:*`. */
  room: string;
  ops: RealtimeGrantOp[];
}

/** Stamped into presence and messages by the server; clients can't spoof it. */
export interface RealtimeTokenInfo {
  name?: string;
  color?: string;
  avatar?: string;
}

export interface RealtimeTokenClaims {
  iss: string;
  aud: string | string[];
  sub: string;
  pid: string;
  iat: number;
  exp: number;
  jti: string;
  info?: RealtimeTokenInfo;
  grants: RealtimeGrant[];
  meta?: Record<string, unknown>;
}

export function defaultRealtimeIssuer(projectId: string) {
  return `fimidx:project:${projectId}`;
}

// --- Frames ---

/** Client events may not start with these; they are reserved for backends. */
export const kRealtimeReservedEventPrefixes = ['server.', 'fimidx.'] as const;

export interface RealtimeCursor {
  epoch: string;
  /** Decimal string; sequences can exceed 2^53. */
  seq: string;
}

export type RealtimeClientFrame =
  | {op: 'auth'; token: string}
  | {op: 'auth.refresh'; id: string; token: string}
  | {op: 'join'; id: string; room: string; resumeFrom?: RealtimeCursor}
  | {op: 'leave'; id?: string; room: string}
  | {
      op: 'publish';
      /** Stable across retries; scoped to project, room and publisher. */
      id: string;
      room: string;
      event: string;
      data?: unknown;
      /** Not sequenced, stored or retried (cursors, typing). */
      ephemeral?: boolean;
      /** Deliver to the sender too. */
      echo?: boolean;
    }
  | {
      op: 'presence.set';
      id?: string;
      room: string;
      state: Record<string, unknown>;
    }
  | {op: 'history'; id: string; room: string; before?: string; limit?: number};

export type RealtimeSender =
  | {sub: string; connectionId: string; info?: RealtimeTokenInfo}
  | {server: true};

export interface RealtimePresenceMember {
  sub: string;
  connectionIds: string[];
  info?: RealtimeTokenInfo;
  state?: Record<string, unknown>;
}

export interface RealtimeHistoryItem {
  seq: string;
  event: string;
  data?: unknown;
  from: RealtimeSender;
  at: number;
}

export type RealtimeServerFrame =
  | {op: 'authenticated'; id?: string; connectionId: string; expiresAt: number}
  | {
      op: 'joined';
      id?: string;
      room: string;
      roomIndex: number;
      epoch: string;
      seq: string;
      presence?: RealtimePresenceMember[];
      /** Every missed event is replayed after this frame, in order. */
      resumed?: boolean;
    }
  | {op: 'left'; id?: string; room: string; code?: number; reason?: string}
  | {
      op: 'message';
      room: string;
      event: string;
      data?: unknown;
      /** Absent for ephemeral events. */
      seq?: string;
      from: RealtimeSender;
    }
  | {op: 'cursor'; room: string; seq: string}
  | {
      op: 'presence.diff';
      room: string;
      joins: RealtimePresenceMember[];
      leaves: {sub: string; connectionId: string}[];
      updates: RealtimePresenceMember[];
    }
  | {op: 'ack'; id: string; seq?: string}
  | {
      op: 'error';
      id?: string;
      code: RealtimeErrorCode;
      message: string;
      retryable: boolean;
      retryAfterMs?: number;
      room?: string;
    }
  | {
      op: 'history';
      id: string;
      room: string;
      /** Oldest first. */
      items: RealtimeHistoryItem[];
      /** Older retained events exist before the first item. */
      hasMore: boolean;
      /** Events are missing in range (deleted or lost): resync, don't replay. */
      gap?: boolean;
    }
  | {op: 'resync_required'; room: string; reason?: string};

export type RealtimeServerOp = RealtimeServerFrame['op'];
