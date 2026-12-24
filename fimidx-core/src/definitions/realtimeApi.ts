import { z } from "zod";
import {
  type IRealtimeKey,
  type IRealtimeQuota,
  type IRealtimeRule,
  kRealtimeCloseCodes,
  kRealtimeKeyStatus,
  kRealtimeLimits,
  realtimeOriginSchema,
  realtimePublicKeySchema,
  realtimeRoomNameSchema,
  realtimeRoomPatternSchema,
  realtimeRuleSettingsSchema,
} from "./realtime.js";
import {
  type realtimeHistoryItemSchema,
  realtimeEventNameSchema,
  type realtimePresenceMemberSchema,
  realtimeSeqSchema,
} from "./realtimeProtocol.js";
import { kId0 } from "./system.js";

/**
 * Realtime state is per project, so org-wide callers must still name the
 * project they act on.
 */
export const realtimeProjectIdSchema = z
  .string()
  .min(1)
  .refine((value) => value !== kId0, {
    message: "projectId must name a project",
  });

export const addRealtimeKeySchema = z.object({
  name: z.string().min(1).max(100),
  publicKey: realtimePublicKeySchema,
  /** Defaults to `fimidx:project:<projectId>`. */
  issuer: z.string().min(1).max(200).optional(),
  allowedOrigins: z
    .array(realtimeOriginSchema)
    .max(kRealtimeLimits.maxOriginsPerKey)
    .default([]),
  allowNoOrigin: z.boolean().default(false),
});

export const updateRealtimeKeySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  status: z
    .enum([kRealtimeKeyStatus.active, kRealtimeKeyStatus.disabled])
    .optional(),
  allowedOrigins: z
    .array(realtimeOriginSchema)
    .max(kRealtimeLimits.maxOriginsPerKey)
    .optional(),
  allowNoOrigin: z.boolean().optional(),
});

export type AddRealtimeKeyArgs = z.input<typeof addRealtimeKeySchema>;
export type UpdateRealtimeKeyArgs = z.input<typeof updateRealtimeKeySchema>;

export const addRealtimeRuleSchema = realtimeRuleSettingsSchema.extend({
  pattern: realtimeRoomPatternSchema,
});

export const updateRealtimeRuleSchema = realtimeRuleSettingsSchema
  .partial()
  .extend({
    pattern: realtimeRoomPatternSchema.optional(),
    /** Issues a new webhook signing secret, returned once in the response. */
    rotateWebhookSecret: z.boolean().optional(),
  });

export type AddRealtimeRuleArgs = z.input<typeof addRealtimeRuleSchema>;
export type UpdateRealtimeRuleArgs = z.input<typeof updateRealtimeRuleSchema>;

const idSchema = z.string().min(1).max(200);

export const addRealtimeKeyEndpointSchema = addRealtimeKeySchema.extend({
  projectId: realtimeProjectIdSchema,
});
export const getRealtimeKeysEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
});
export const updateRealtimeKeyEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  keyId: idSchema,
  update: updateRealtimeKeySchema,
});
export const deleteRealtimeKeyEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  keyId: idSchema,
});

export const addRealtimeRuleEndpointSchema = addRealtimeRuleSchema.extend({
  projectId: realtimeProjectIdSchema,
});
export const getRealtimeRulesEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
});
export const updateRealtimeRuleEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  ruleId: idSchema,
  update: updateRealtimeRuleSchema,
});
export const deleteRealtimeRuleEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  ruleId: idSchema,
});

export type AddRealtimeKeyEndpointArgs = z.input<
  typeof addRealtimeKeyEndpointSchema
>;
export type GetRealtimeKeysEndpointArgs = z.input<
  typeof getRealtimeKeysEndpointSchema
>;
export type UpdateRealtimeKeyEndpointArgs = z.input<
  typeof updateRealtimeKeyEndpointSchema
>;
export type DeleteRealtimeKeyEndpointArgs = z.input<
  typeof deleteRealtimeKeyEndpointSchema
>;
export type AddRealtimeRuleEndpointArgs = z.input<
  typeof addRealtimeRuleEndpointSchema
>;
export type GetRealtimeRulesEndpointArgs = z.input<
  typeof getRealtimeRulesEndpointSchema
>;
export type UpdateRealtimeRuleEndpointArgs = z.input<
  typeof updateRealtimeRuleEndpointSchema
>;
export type DeleteRealtimeRuleEndpointArgs = z.input<
  typeof deleteRealtimeRuleEndpointSchema
>;

export interface IRealtimeKeyEndpointResponse {
  key: IRealtimeKey;
}
export interface IGetRealtimeKeysEndpointResponse {
  keys: IRealtimeKey[];
}
export interface IRealtimeRuleEndpointResponse {
  rule: IRealtimeRule;
}
export interface IGetRealtimeRulesEndpointResponse {
  rules: IRealtimeRule[];
}

const subSchema = z.string().min(1).max(200);
const connectionIdSchema = z.string().min(1).max(200);

export const realtimeServerMessageSchema = z
  .object({
    room: realtimeRoomNameSchema.optional(),
    /** Delivers to each user's `user:<sub>` room instead of `room`. */
    toUsers: z.array(subSchema).min(1).max(100).optional(),
    event: realtimeEventNameSchema,
    data: z.unknown().optional(),
    /** Stable ID for retries; identical retries return the first result. */
    id: z.string().min(1).max(kRealtimeLimits.maxPublishIdLength).optional(),
    /** Sends this connection a `cursor` instead, e.g. the user who made the change. */
    excludeConnectionId: connectionIdSchema.optional(),
    /** Not sequenced or stored. */
    ephemeral: z.boolean().optional(),
  })
  .refine((message) => !message.room !== !message.toUsers, {
    message: "Set exactly one of room or toUsers",
  });

export type RealtimeServerMessage = z.infer<typeof realtimeServerMessageSchema>;

export const publishRealtimeEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  messages: z.array(realtimeServerMessageSchema).min(1).max(100),
});

export type RealtimeServerPublishResult =
  | {
      room: string;
      status: "published" | "duplicate";
      epoch: string;
      seq: string;
    }
  | { room: string; status: "ephemeral" }
  | {
      room: string;
      status: "error";
      error: { code: string; message: string; retryable: boolean };
    };

export interface IPublishRealtimeEndpointResponse {
  /** One per target room, in request order (`toUsers` expands). */
  results: RealtimeServerPublishResult[];
}

export const getRealtimeRoomsEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  cursor: z.string().max(40).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  pattern: realtimeRoomPatternSchema.optional(),
});

export interface IGetRealtimeRoomsEndpointResponse {
  rooms: { room: string; connections: number }[];
  /** Pass back to get the next page; null when done. */
  cursor: string | null;
}

export const kickRealtimeEndpointSchema = z
  .object({
    projectId: realtimeProjectIdSchema,
    room: realtimeRoomNameSchema.optional(),
    roomPattern: realtimeRoomPatternSchema.optional(),
    sub: subSchema.optional(),
    connectionId: connectionIdSchema.optional(),
    jti: z.string().min(1).max(200).optional(),
    code: z
      .number()
      .int()
      .min(kRealtimeCloseCodes.appDefinedMin)
      .max(kRealtimeCloseCodes.appDefinedMax)
      .default(kRealtimeCloseCodes.appDefinedMin),
    reason: z.string().max(120).default("kicked"),
  })
  .refine(
    (input) =>
      Boolean(
        input.room ||
        input.roomPattern ||
        input.sub ||
        input.connectionId ||
        input.jti,
      ),
    {
      message:
        "Filter by at least one of room, roomPattern, sub, connectionId or jti",
    },
  );

export const revokeRealtimeEndpointSchema = z
  .object({
    projectId: realtimeProjectIdSchema,
    jti: z.string().min(1).max(200).optional(),
    sub: subSchema.optional(),
    roomPattern: realtimeRoomPatternSchema.optional(),
  })
  .refine((input) => Boolean(input.jti || input.sub), {
    message: "Provide a jti or a sub to revoke",
  });

export const getRealtimePresenceEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  room: realtimeRoomNameSchema,
});

export const getRealtimeHistoryEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  room: realtimeRoomNameSchema,
  /** Read events older than this sequence (exclusive); the latest if omitted. */
  before: realtimeSeqSchema.optional(),
  limit: z.number().int().min(1).max(500).default(50),
});

export const deleteRealtimeSubjectEventsEndpointSchema = z.object({
  projectId: realtimeProjectIdSchema,
  sub: subSchema,
});

const usageDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a UTC date as YYYY-MM-DD");

export const getRealtimeUsageEndpointSchema = z
  .object({
    projectId: realtimeProjectIdSchema,
    /** Inclusive UTC days. Both default to the last 30 days. */
    fromDay: usageDaySchema.optional(),
    toDay: usageDaySchema.optional(),
  })
  .refine(
    (input) => !input.fromDay || !input.toDay || input.fromDay <= input.toDay,
    { message: "fromDay must not be after toDay" },
  );

export interface IRealtimeUsageDayResponse {
  /** UTC `YYYY-MM-DD`. */
  day: string;
  connectionMs: number;
  connectionMinutes: number;
  connections: number;
  peakConnections: number;
  messagesIn: number;
  bytesIn: number;
  messagesOut: number;
  bytesOut: number;
  publishes: number;
}

export interface IGetRealtimeUsageEndpointResponse {
  /** Oldest first; days without usage are omitted. */
  days: IRealtimeUsageDayResponse[];
  /** Limits the operator set for this project; null leaves the platform default. */
  quota: IRealtimeQuota;
}

export interface IGetRealtimePresenceEndpointResponse {
  /** One entry per user, with all of that user's connection IDs. */
  members: z.infer<typeof realtimePresenceMemberSchema>[];
}

export interface IGetRealtimeHistoryEndpointResponse {
  /** Oldest first. */
  items: z.infer<typeof realtimeHistoryItemSchema>[];
  /** Older retained events exist before the first item. */
  hasMore: boolean;
  /** Events are missing inside the range or at the head. */
  gap: boolean;
  epoch: string | null;
  /** The room's latest sequence, or null if it has none. */
  headSeq: string | null;
}

export interface IDeleteRealtimeSubjectEventsEndpointResponse {
  /** Retained events removed from history. */
  deleted: number;
}

export type PublishRealtimeEndpointArgs = z.input<
  typeof publishRealtimeEndpointSchema
>;
export type GetRealtimeRoomsEndpointArgs = z.input<
  typeof getRealtimeRoomsEndpointSchema
>;
export type KickRealtimeEndpointArgs = z.input<
  typeof kickRealtimeEndpointSchema
>;
export type RevokeRealtimeEndpointArgs = z.input<
  typeof revokeRealtimeEndpointSchema
>;

export type GetRealtimePresenceEndpointArgs = z.input<
  typeof getRealtimePresenceEndpointSchema
>;
export type GetRealtimeHistoryEndpointArgs = z.input<
  typeof getRealtimeHistoryEndpointSchema
>;
export type DeleteRealtimeSubjectEventsEndpointArgs = z.input<
  typeof deleteRealtimeSubjectEventsEndpointSchema
>;
export type GetRealtimeUsageEndpointArgs = z.input<
  typeof getRealtimeUsageEndpointSchema
>;
