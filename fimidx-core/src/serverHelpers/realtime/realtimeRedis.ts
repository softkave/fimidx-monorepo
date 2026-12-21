import type { Redis } from "ioredis";
import { v7 as uuidv7 } from "uuid";
import { OwnServerError } from "../../common/error.js";
import { getRedisConfig } from "../../common/serviceConfig.js";
import { getSharedRedisClient } from "../../db/fimidx.redis.js";
import {
  encodeControlMessage,
  type IRealtimeControlMessage,
} from "../../realtime/control.js";
import { RealtimeRedisKeys } from "../../realtime/redisKeys.js";

export interface RealtimeRedisContext {
  redis: Redis;
  keys: RealtimeRedisKeys;
}

/** Shared command client and key namer for control-plane callers. */
export function getRealtimeRedisContext(): RealtimeRedisContext {
  return {
    redis: getSharedRedisClient(),
    keys: new RealtimeRedisKeys(getRedisConfig().keyPrefix),
  };
}

export async function publishRealtimeControl(
  ctx: RealtimeRedisContext,
  message: IRealtimeControlMessage
) {
  await ctx.redis.publish(ctx.keys.controlChannel(), encodeControlMessage(message));
}

/**
 * Policy writes must still succeed when Redis is briefly unavailable; nodes
 * drop cached policy within 30 seconds regardless.
 */
export async function notifyRealtimePolicyChanged(
  projectId: string,
  ctx: RealtimeRedisContext = getRealtimeRedisContext()
) {
  try {
    await publishRealtimeControl(ctx, { type: "policy.invalidate", projectId });
  } catch {
    // Bounded by the policy cache TTL.
  }
}

const kReleaseLockScript = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0`;

/**
 * Serializes policy writes for one project so overlap checks can't race.
 * Fails with 409 if the lock can't be acquired quickly.
 */
export async function withRealtimePolicyLock<T>(
  projectId: string,
  fn: () => Promise<T>,
  ctx: RealtimeRedisContext = getRealtimeRedisContext()
): Promise<T> {
  const key = ctx.keys.policyLock(projectId);
  const token = uuidv7();
  const deadline = Date.now() + 5_000;
  for (;;) {
    const acquired = await ctx.redis.set(key, token, "PX", 15_000, "NX");
    if (acquired === "OK") {
      break;
    }

    if (Date.now() > deadline) {
      throw new OwnServerError(
        "Realtime settings are being changed; retry shortly",
        409
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  try {
    return await fn();
  } finally {
    await ctx.redis.eval(kReleaseLockScript, 1, key, token).catch(() => {});
  }
}
