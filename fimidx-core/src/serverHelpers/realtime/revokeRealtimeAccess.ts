import { kOwnServerErrorCodes, OwnServerError } from "../../common/error.js";
import {
  RealtimeRevocations,
  type RealtimeRevokeInput,
} from "../../realtime/revocations.js";
import { isValidRoomPattern } from "../../realtime/rooms.js";
import {
  getRealtimeRedisContext,
  publishRealtimeControl,
  type RealtimeRedisContext,
} from "./realtimeRedis.js";

/**
 * Persists a revocation, then broadcasts it so nodes recheck affected
 * connections immediately. Persisting first means a node that misses the
 * broadcast still enforces it on its next check.
 */
export async function revokeRealtimeAccess(
  input: RealtimeRevokeInput,
  ctx: RealtimeRedisContext = getRealtimeRedisContext()
) {
  if (!input.jti && !input.sub) {
    throw new OwnServerError(
      "Provide a jti or a sub to revoke",
      kOwnServerErrorCodes.BadRequest
    );
  }

  if (input.roomPattern !== undefined && !isValidRoomPattern(input.roomPattern)) {
    throw new OwnServerError("Invalid room pattern", kOwnServerErrorCodes.BadRequest);
  }

  await new RealtimeRevocations(ctx.redis, ctx.keys).revoke(input);
  await publishRealtimeControl(ctx, {
    type: "revocation",
    projectId: input.projectId,
    ...(input.jti ? { jti: input.jti } : {}),
    ...(input.sub ? { sub: input.sub } : {}),
    ...(input.roomPattern ? { roomPattern: input.roomPattern } : {}),
  });
}
