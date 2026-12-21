import { z } from "zod";
import {
  type IRealtimeKey,
  type IRealtimeRule,
  kRealtimeKeyStatus,
  kRealtimeLimits,
  realtimeOriginSchema,
  realtimePublicKeySchema,
  realtimeRoomPatternSchema,
  realtimeRuleSettingsSchema,
} from "./realtime.js";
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
  .extend({ pattern: realtimeRoomPatternSchema.optional() });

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
