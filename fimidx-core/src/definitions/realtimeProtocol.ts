import { z } from "zod";
import {
  kRealtimeLimits,
  realtimeRoomNameSchema,
  realtimeTokenInfoSchema,
} from "./realtime.js";

/**
 * `fimidx.realtime.v1` wire protocol. JSON text frames are `{op, ...}`.
 * Binary frames are `opcode (1 byte) | varint roomIndex | payload`, with the
 * room index assigned per connection in `joined`.
 *
 * Frozen examples live in `realtime/protocolExamples.ts` and are snapshot
 * tested; changing a frame shape is a protocol version change.
 */

/** Client-published events may not use these prefixes; they are app/server owned. */
export const kRealtimeReservedEventPrefixes = ["server.", "fimidx."] as const;

const eventNameSchema = z
  .string()
  .min(1)
  .max(kRealtimeLimits.maxEventNameLength)
  .regex(/^[\w.\-:]+$/, {
    message: "Event names are [A-Za-z0-9_.:-]",
  });

/** Any valid event name, including server-reserved prefixes. */
export const realtimeEventNameSchema = eventNameSchema;

/** Request IDs correlate acks and errors; publish IDs also dedupe retries. */
const requestIdSchema = z
  .string()
  .min(1)
  .max(kRealtimeLimits.maxPublishIdLength)
  .regex(/^[\x21-\x7e]+$/, { message: "IDs are printable ASCII" });

/** Decimal string; sequences can exceed 2^53 over a room's life. */
export const realtimeSeqSchema = z.string().regex(/^(0|[1-9]\d{0,19})$/);
export const realtimeEpochSchema = z.string().min(1).max(64).regex(/^[\w\-]+$/);

export const realtimeCursorSchema = z.object({
  epoch: realtimeEpochSchema,
  seq: realtimeSeqSchema,
});

// --- Client -> server ---

export const realtimeAuthFrameSchema = z
  .object({ op: z.literal("auth"), token: z.string().min(1) })
  .strict();

export const realtimeAuthRefreshFrameSchema = z
  .object({
    op: z.literal("auth.refresh"),
    id: requestIdSchema,
    token: z.string().min(1),
  })
  .strict();

export const realtimeJoinFrameSchema = z
  .object({
    op: z.literal("join"),
    id: requestIdSchema,
    room: realtimeRoomNameSchema,
    resumeFrom: realtimeCursorSchema.optional(),
  })
  .strict();

export const realtimeLeaveFrameSchema = z
  .object({
    op: z.literal("leave"),
    id: requestIdSchema.optional(),
    room: realtimeRoomNameSchema,
  })
  .strict();

export const realtimePublishFrameSchema = z
  .object({
    op: z.literal("publish"),
    /** Stable across retries; scoped to project, room and publisher. */
    id: requestIdSchema,
    room: realtimeRoomNameSchema,
    event: eventNameSchema.refine(
      (event) =>
        !kRealtimeReservedEventPrefixes.some((prefix) => event.startsWith(prefix)),
      { message: "Event name is reserved for the server" }
    ),
    data: z.unknown(),
    /** Not sequenced, stored or retried (cursors, typing). */
    ephemeral: z.boolean().optional(),
    /** Deliver to the sender too. Defaults to false. */
    echo: z.boolean().optional(),
  })
  .strict();

export const realtimePresenceSetFrameSchema = z
  .object({
    op: z.literal("presence.set"),
    id: requestIdSchema.optional(),
    room: realtimeRoomNameSchema,
    state: z.record(z.string(), z.unknown()),
  })
  .strict();

export const realtimeHistoryRequestFrameSchema = z
  .object({
    op: z.literal("history"),
    id: requestIdSchema,
    room: realtimeRoomNameSchema,
    before: realtimeSeqSchema.optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();

export const realtimeClientFrameSchema = z.discriminatedUnion("op", [
  realtimeAuthFrameSchema,
  realtimeAuthRefreshFrameSchema,
  realtimeJoinFrameSchema,
  realtimeLeaveFrameSchema,
  realtimePublishFrameSchema,
  realtimePresenceSetFrameSchema,
  realtimeHistoryRequestFrameSchema,
]);

export type RealtimeClientFrame = z.infer<typeof realtimeClientFrameSchema>;
export type RealtimeClientFrameInput = z.input<typeof realtimeClientFrameSchema>;
export type RealtimeClientOp = RealtimeClientFrame["op"];

// --- Server -> client ---

export const realtimeSenderSchema = z.union([
  z.object({
    sub: z.string(),
    connectionId: z.string(),
    info: realtimeTokenInfoSchema.optional(),
  }),
  z.object({ server: z.literal(true) }),
]);

export const realtimePresenceMemberSchema = z.object({
  sub: z.string(),
  connectionIds: z.array(z.string()),
  info: realtimeTokenInfoSchema.optional(),
  state: z.record(z.string(), z.unknown()).optional(),
});

export const realtimeHistoryItemSchema = z.object({
  seq: realtimeSeqSchema,
  event: z.string(),
  data: z.unknown(),
  from: realtimeSenderSchema,
  at: z.number().int(),
});

export const kRealtimeErrorCodes = {
  invalidFrame: "invalid_frame",
  unauthenticated: "unauthenticated",
  invalidToken: "invalid_token",
  tokenExpired: "token_expired",
  forbidden: "forbidden",
  invalidRoom: "invalid_room",
  notJoined: "not_joined",
  roomLimit: "room_limit",
  roomFull: "room_full",
  payloadTooLarge: "payload_too_large",
  rateLimited: "rate_limited",
  quotaExceeded: "quota_exceeded",
  publishConflict: "publish_conflict",
  historyUnavailable: "history_unavailable",
  unavailable: "unavailable",
} as const;

export type RealtimeErrorCode =
  (typeof kRealtimeErrorCodes)[keyof typeof kRealtimeErrorCodes];

/** Whether a client may retry the same request after backing off. */
export const kRealtimeRetryableErrors = new Set<RealtimeErrorCode>([
  kRealtimeErrorCodes.rateLimited,
  kRealtimeErrorCodes.unavailable,
  kRealtimeErrorCodes.tokenExpired,
]);

export const realtimeServerFrameSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("authenticated"),
      /** Set when answering `auth.refresh`. */
      id: z.string().optional(),
      connectionId: z.string(),
      expiresAt: z.number().int(),
    })
    .strict(),
  z
    .object({
      op: z.literal("joined"),
      id: z.string().optional(),
      room: z.string(),
      roomIndex: z.number().int().min(0),
      epoch: realtimeEpochSchema,
      seq: realtimeSeqSchema,
      presence: z.array(realtimePresenceMemberSchema).optional(),
      /**
       * Set when the join carried `resumeFrom` and the server replayed every
       * missed event, after this frame and in order. `seq` is then the room's
       * position once the replay has been delivered.
       */
      resumed: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("left"),
      id: z.string().optional(),
      room: z.string(),
      /** Set when the server removed the membership (kick, revocation). */
      code: z.number().int().optional(),
      reason: z.string().max(123).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("message"),
      room: z.string(),
      event: z.string(),
      data: z.unknown(),
      /** Absent for ephemeral events. */
      seq: realtimeSeqSchema.optional(),
      from: realtimeSenderSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("cursor"),
      room: z.string(),
      seq: realtimeSeqSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("presence.diff"),
      room: z.string(),
      joins: z.array(realtimePresenceMemberSchema),
      leaves: z.array(z.object({ sub: z.string(), connectionId: z.string() })),
      updates: z.array(realtimePresenceMemberSchema),
    })
    .strict(),
  z
    .object({
      op: z.literal("ack"),
      id: z.string(),
      seq: realtimeSeqSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("error"),
      id: z.string().optional(),
      code: z.enum(
        Object.values(kRealtimeErrorCodes) as [
          RealtimeErrorCode,
          ...RealtimeErrorCode[],
        ]
      ),
      message: z.string(),
      retryable: z.boolean(),
      /** Set on `rate_limited` and `quota_exceeded`; wait at least this long. */
      retryAfterMs: z.number().int().nonnegative().optional(),
      room: z.string().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("history"),
      id: z.string(),
      room: z.string(),
      /** Oldest first. */
      items: z.array(realtimeHistoryItemSchema),
      /** Older retained events exist before the first item. */
      hasMore: z.boolean(),
      /** Events are missing in range (deleted or lost); resync instead of replaying. */
      gap: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("resync_required"),
      room: z.string(),
      reason: z.string().optional(),
    })
    .strict(),
]);

export type RealtimeServerFrame = z.infer<typeof realtimeServerFrameSchema>;
export type RealtimeServerOp = RealtimeServerFrame["op"];

/** Binary frame opcodes. */
export const kRealtimeBinaryOps = {
  /** Yjs sync/update payloads (y-protocols), passed through as-is. */
  yjs: 1,
  /** Yjs awareness payloads. */
  awareness: 2,
  /** Opaque app payloads. */
  app: 3,
} as const;

export type RealtimeBinaryOp =
  (typeof kRealtimeBinaryOps)[keyof typeof kRealtimeBinaryOps];
