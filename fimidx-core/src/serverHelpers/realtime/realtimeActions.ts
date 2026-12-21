import type {
  RealtimeServerMessage,
  RealtimeServerPublishResult,
} from "../../definitions/realtimeApi.js";
import { kRealtimeErrorCodes } from "../../definitions/realtimeProtocol.js";
import { payloadByteLength } from "../../realtime/codec.js";
import { listRealtimeActiveRooms } from "../../realtime/membership.js";
import {
  publishToRoom,
  RealtimePublishConflictError,
  RealtimePublishUncertainError,
} from "../../realtime/publish.js";
import { isValidRoomName, selectRuleForRoom } from "../../realtime/rooms.js";
import { flushRealtimeUsage, realtimeUsageDay } from "../../realtime/usage.js";
import type { IObjStorage } from "../../storage/types.js";
import {
  getRealtimeRedisContext,
  publishRealtimeControl,
  type RealtimeRedisContext,
} from "./realtimeRedis.js";
import { getRealtimeRules } from "./realtimeRules.js";

export function realtimeUserRoom(sub: string) {
  return `user:${sub}`;
}

/**
 * Publishes backend messages. Each target room is published independently,
 * in order, and gets its own result; one failure doesn't stop the rest. Rooms
 * still need a matching rule, which sets history and the payload cap.
 */
export async function publishRealtimeServerMessages(params: {
  projectId: string;
  messages: RealtimeServerMessage[];
  /** Dedupe scope for message IDs, e.g. `token:<clientTokenId>`. */
  publisher: string;
  storage?: IObjStorage;
  ctx?: RealtimeRedisContext;
}): Promise<RealtimeServerPublishResult[]> {
  const { projectId, publisher } = params;
  const ctx = params.ctx ?? getRealtimeRedisContext();
  const rules = await getRealtimeRules({ projectId, storage: params.storage });
  const results: RealtimeServerPublishResult[] = [];
  for (const message of params.messages) {
    const rooms = message.room
      ? [message.room]
      : (message.toUsers ?? []).map(realtimeUserRoom);
    for (const room of rooms) {
      const fail = (code: string, text: string, retryable = false) =>
        results.push({
          room,
          status: "error",
          error: { code, message: text, retryable },
        });

      if (!isValidRoomName(room)) {
        fail(kRealtimeErrorCodes.invalidRoom, "Invalid room name");
        continue;
      }

      const rule = selectRuleForRoom(rules, room);
      if (!rule) {
        fail(kRealtimeErrorCodes.forbidden, "No rule allows this room");
        continue;
      }

      if (payloadByteLength(message.data) > rule.maxPayloadBytes) {
        fail(
          kRealtimeErrorCodes.payloadTooLarge,
          `Payload exceeds ${rule.maxPayloadBytes} bytes`,
        );
        continue;
      }

      try {
        const result = await publishToRoom(ctx, {
          projectId,
          room,
          event: message.event,
          data: message.data,
          from: { server: true },
          publisher,
          publishId: message.id,
          exclude: message.excludeConnectionId
            ? [message.excludeConnectionId]
            : [],
          ephemeral: message.ephemeral,
          history: rule.history,
        });
        results.push({ room, ...result });
      } catch (error) {
        if (error instanceof RealtimePublishConflictError) {
          fail(kRealtimeErrorCodes.publishConflict, error.message);
        } else if (error instanceof RealtimePublishUncertainError) {
          fail(kRealtimeErrorCodes.unavailable, error.message, true);
        } else {
          throw error;
        }
      }
    }
  }

  const accepted = results.filter(
    (r) => r.status === "published" || r.status === "ephemeral",
  ).length;
  if (accepted) {
    const { error } = await flushRealtimeUsage(ctx, [
      {
        projectId,
        day: realtimeUsageDay(),
        counters: { publishes: accepted },
        peakConnections: 0,
      },
    ]);
    if (error) {
      // Not fimidxConsoleLogger: that needs web-app config, and socket nodes
      // import this module.
      console.error("Failed to record realtime usage", { projectId, error });
    }
  }

  return results;
}

/**
 * Disconnects current connections matching every given filter. With `room`
 * or `roomPattern` they only leave those rooms; otherwise the socket closes
 * with `code`. Reconnects are not blocked; use `revokeRealtimeAccess` too.
 */
export async function kickRealtimeConnections(
  input: {
    projectId: string;
    room?: string;
    roomPattern?: string;
    sub?: string;
    connectionId?: string;
    jti?: string;
    code: number;
    reason: string;
  },
  ctx: RealtimeRedisContext = getRealtimeRedisContext(),
) {
  await publishRealtimeControl(ctx, { type: "kick", ...input });
}

export async function getRealtimeActiveRooms(
  params: Parameters<typeof listRealtimeActiveRooms>[1],
  ctx: RealtimeRedisContext = getRealtimeRedisContext(),
) {
  return listRealtimeActiveRooms(ctx, params);
}
