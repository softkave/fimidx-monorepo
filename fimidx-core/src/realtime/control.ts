import { z } from "zod";

/**
 * Messages on the realtime control channel. Every node subscribes to it.
 * Senders must persist durable state (revocations) before publishing, because
 * a node that misses a message still rechecks on its timer and after Redis
 * reconnects.
 */
export const realtimeControlMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("policy.invalidate"),
    projectId: z.string(),
  }),
  z.object({
    type: z.literal("revocation"),
    projectId: z.string(),
    jti: z.string().optional(),
    sub: z.string().optional(),
    roomPattern: z.string().optional(),
  }),
  z.object({
    type: z.literal("kick"),
    projectId: z.string(),
    room: z.string().optional(),
    roomPattern: z.string().optional(),
    sub: z.string().optional(),
    connectionId: z.string().optional(),
    jti: z.string().optional(),
    code: z.number().int(),
    reason: z.string().max(120),
  }),
]);

export type IRealtimeControlMessage = z.infer<
  typeof realtimeControlMessageSchema
>;

export function encodeControlMessage(message: IRealtimeControlMessage) {
  return JSON.stringify(realtimeControlMessageSchema.parse(message));
}

export function decodeControlMessage(
  raw: string
): IRealtimeControlMessage | null {
  try {
    const parsed = realtimeControlMessageSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
