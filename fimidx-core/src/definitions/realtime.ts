import { z } from "zod";

/**
 * Shared definitions for fimidx realtime: connection-token claims, signing
 * keys, room rules, wire-protocol limits and close codes. Used by the socket
 * nodes (fimidx-realtime), the control plane (ixtb-nextjs) and the SDKs.
 */

export const kRealtimeProtocol = "fimidx.realtime.v1";
export const kRealtimeAudience = "fimidx-realtime";

export const kRealtimeLimits = {
  /** Connection tokens may live at most this long (exp - iat). */
  maxTokenLifetimeSec: 15 * 60,
  clockSkewSec: 30,
  authTimeoutMs: 5_000,
  authFrameMaxBytes: 16 * 1024,
  /** Route-wide frame cap; room rules may be stricter. */
  maxFrameBytes: 1024 * 1024,
  maxJsonDepth: 32,
  maxRoomNameLength: 200,
  maxRoomSegments: 16,
  maxGrants: 50,
  maxRoomsPerConnection: 100,
  /** Serialized size cap of one connection's presence state. */
  maxPresenceStateBytes: 4 * 1024,
  /** `presence.set` frames per connection per second (burst of twice that). */
  presenceSetsPerSec: 5,
  /** Live messages held while a join reads its watermark and replay. */
  maxJoinBufferEnvelopes: 1_000,
  /** `history` requests per connection per second (burst of twice that). */
  historyReadsPerSec: 5,
  /** Members returned in a `joined` frame or presence read. */
  maxPresenceMembers: 1_000,
  maxPublishIdLength: 128,
  maxEventNameLength: 128,
  /** Publish IDs dedupe identical retries for this long. */
  dedupeWindowMs: 15 * 60 * 1000,
  /** Policy cache entries (keys, rules) expire after this. */
  policyCacheTtlMs: 30_000,
  /** Active grants are rechecked at least this often. */
  grantRecheckIntervalMs: 30_000,
  /** Close affected sockets if Redis has not recovered after this. */
  redisOutageCloseMs: 10_000,
  maxKeysPerProject: 10,
  maxRulesPerProject: 200,
  maxOriginsPerKey: 50,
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
  /** Unauthenticated sockets that do not send `auth` in time. */
  authTimeout: 4408,
  protocolError: 4400,
  /** 4500-4999 are app-defined and passed through the kick API. */
  appDefinedMin: 4500,
  appDefinedMax: 4999,
} as const;

/** Clients must not reconnect after these. */
export const kRealtimeTerminalCloseCodes = new Set<number>([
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

export const kRealtimeGrantOps = {
  subscribe: "subscribe",
  publish: "publish",
  presence: "presence",
  history: "history",
} as const;

export type RealtimeGrantOp =
  (typeof kRealtimeGrantOps)[keyof typeof kRealtimeGrantOps];

export const realtimeGrantOpSchema = z.enum([
  kRealtimeGrantOps.subscribe,
  kRealtimeGrantOps.publish,
  kRealtimeGrantOps.presence,
  kRealtimeGrantOps.history,
]);

/** Room names: colon-delimited segments of word chars, dots and dashes. */
export const kRealtimeRoomNameRegex = /^[\w.\-]+(:[\w.\-]+)*$/;
/** Patterns additionally allow `*` as a whole single segment. */
export const kRealtimeRoomPatternRegex = /^([\w.\-]+|\*)(:([\w.\-]+|\*))*$/;

export const realtimeRoomNameSchema = z
  .string()
  .min(1)
  .max(kRealtimeLimits.maxRoomNameLength)
  .regex(kRealtimeRoomNameRegex, {
    message: "Room names are colon-delimited segments of [A-Za-z0-9_.-]",
  })
  .refine(
    (room) => room.split(":").length <= kRealtimeLimits.maxRoomSegments,
    { message: `Rooms may have at most ${kRealtimeLimits.maxRoomSegments} segments` }
  );

export const realtimeRoomPatternSchema = z
  .string()
  .min(1)
  .max(kRealtimeLimits.maxRoomNameLength)
  .regex(kRealtimeRoomPatternRegex, {
    message:
      "Room patterns are colon-delimited segments of [A-Za-z0-9_.-] or a single `*`",
  })
  .refine(
    (room) => room.split(":").length <= kRealtimeLimits.maxRoomSegments,
    { message: `Patterns may have at most ${kRealtimeLimits.maxRoomSegments} segments` }
  );

export const realtimeGrantSchema = z.object({
  room: realtimeRoomPatternSchema,
  ops: z.array(realtimeGrantOpSchema).min(1).max(4),
});

export type IRealtimeGrant = z.infer<typeof realtimeGrantSchema>;

export const realtimeTokenInfoSchema = z
  .object({
    name: z.string().max(200).optional(),
    color: z.string().max(32).optional(),
    avatar: z.string().max(2048).optional(),
  })
  .strict();

/** Claims of a connection token. Header must be `{alg: "EdDSA", kid, typ: "JWT"}`. */
export const realtimeTokenClaimsSchema = z.object({
  iss: z.string().min(1).max(200),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string().min(1).max(200),
  pid: z.string().min(1).max(200),
  iat: z.number().int(),
  exp: z.number().int(),
  jti: z.string().min(1).max(128),
  info: realtimeTokenInfoSchema.optional(),
  grants: z.array(realtimeGrantSchema).max(kRealtimeLimits.maxGrants),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export type IRealtimeTokenClaims = z.infer<typeof realtimeTokenClaimsSchema>;

export const kRealtimeKeyStatus = {
  active: "active",
  disabled: "disabled",
} as const;

export type RealtimeKeyStatus =
  (typeof kRealtimeKeyStatus)[keyof typeof kRealtimeKeyStatus];

/** Raw Ed25519 public key (32 bytes), base64url encoded (JWK `x`). */
export const realtimePublicKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, {
    message: "publicKey must be a base64url-encoded 32-byte Ed25519 key",
  });

export const realtimeOriginSchema = z
  .string()
  .max(300)
  .regex(/^https?:\/\/[^/\s]+$/, {
    message: "Origins look like https://app.example.com (no path)",
  });

export interface IRealtimeKey {
  id: string;
  projectId: string;
  groupId: string;
  kid: string;
  name: string;
  publicKey: string;
  /** Expected `iss` claim for tokens signed with this key. */
  issuer: string;
  status: RealtimeKeyStatus;
  /** Browser origins allowed for connections authenticated by this key. */
  allowedOrigins: string[];
  /** Allow clients that send no Origin header (servers, native apps). */
  allowNoOrigin: boolean;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  createdByType: string;
  updatedBy: string;
  updatedByType: string;
}

export type IRealtimeKeyObjRecord = Pick<
  IRealtimeKey,
  | "kid"
  | "name"
  | "publicKey"
  | "issuer"
  | "status"
  | "allowedOrigins"
  | "allowNoOrigin"
>;

export const kRealtimeYjsModes = {
  none: "none",
  relay: "relay",
  authority: "authority",
} as const;

/** Where webhook batches are POSTed. No embedded credentials. */
export const realtimeWebhookUrlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }, "Webhook URLs must be http(s) without credentials");

export const realtimeRuleSettingsSchema = z.object({
  clientPublish: z.boolean().default(false),
  presence: z.boolean().default(false),
  history: z
    .object({
      maxLength: z.number().int().min(1).max(10_000),
      retentionSec: z
        .number()
        .int()
        .min(60)
        .max(7 * 24 * 60 * 60),
    })
    .nullable()
    .default(null),
  maxMembers: z.number().int().min(1).max(1_000_000).nullable().default(null),
  maxPayloadBytes: z
    .number()
    .int()
    .min(1)
    .max(kRealtimeLimits.maxFrameBytes)
    .default(64 * 1024),
  publishRatePerSec: z.number().min(0.1).max(1_000).default(20),
  webhookEvents: z
    .array(
      z.enum([
        "room.occupied",
        "room.vacated",
        "member.joined",
        "member.left",
        "client.event",
      ])
    )
    .max(5)
    .default([]),
  /**
   * Receives signed batches of `webhookEvents` for rooms matching this rule.
   * https only unless the worker allows private hosts (dev and tests).
   */
  webhookUrl: realtimeWebhookUrlSchema.nullable().default(null),
  /** Stricter browser-origin policy for this room pattern, checked on join. */
  allowedOrigins: z.array(realtimeOriginSchema).max(50).nullable().default(null),
  yjsMode: z
    .enum([kRealtimeYjsModes.none, kRealtimeYjsModes.relay, kRealtimeYjsModes.authority])
    .default(kRealtimeYjsModes.none),
  /** No presence and no per-member join/leave events; for huge rooms. */
  broadcastOnly: z.boolean().default(false),
});

export type IRealtimeRuleSettings = z.infer<typeof realtimeRuleSettingsSchema>;

export interface IRealtimeRule extends IRealtimeRuleSettings {
  /**
   * HMAC secret for webhook signatures. Only present on the response that
   * created or rotated it; it is never returned by reads.
   */
  webhookSecret?: string;
  id: string;
  projectId: string;
  groupId: string;
  pattern: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  createdByType: string;
  updatedBy: string;
  updatedByType: string;
}

export type IRealtimeRuleObjRecord = IRealtimeRuleSettings & {
  pattern: string;
  webhookSecret?: string;
};

export interface IRealtimeUsage {
  id: string;
  projectId: string;
  groupId: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  connectionSeconds: number;
  peakConnections: number;
  messagesIn: number;
  messagesOut: number;
  bytesIn: number;
  bytesOut: number;
}

/**
 * Per-project limits set by the operator, not by project members. A null
 * field leaves the node's platform default in place. Rates are per second;
 * the daily limits reset at 00:00 UTC.
 */
export const realtimeQuotaSchema = z
  .object({
    /** Concurrent connections across all nodes. 0 blocks new connections. */
    maxConnections: z.number().int().min(0).max(10_000_000).nullable().default(null),
    /** Messages per second across the project (publishes from sockets). */
    messagesPerSec: z.number().int().min(1).max(10_000_000).nullable().default(null),
    /** Inbound payload bytes per second across the project. */
    bytesPerSec: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
    /** Accepted publishes per UTC day, from sockets and the server. 0 blocks publishing. */
    dailyPublishes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
    /** Connection minutes per UTC day. New connections are refused once reached. 0 blocks. */
    dailyConnectionMinutes: z
      .number()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .default(null),
  })
  .strict();

export type IRealtimeQuota = z.infer<typeof realtimeQuotaSchema>;

export const kEmptyRealtimeQuota: IRealtimeQuota = {
  maxConnections: null,
  messagesPerSec: null,
  bytesPerSec: null,
  dailyPublishes: null,
  dailyConnectionMinutes: null,
};

export type IRealtimeQuotaObjRecord = IRealtimeQuota & { scope: "project" };
