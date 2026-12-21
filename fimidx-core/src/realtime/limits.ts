import type { Redis } from "ioredis";
import type { RealtimeRedisKeys } from "./redisKeys.js";

/**
 * Token bucket. KEYS[1] hash {t: tokens, ts: last refill ms}.
 * ARGV: rate per second, burst, cost, nowMs. Returns {allowed, retryAfterMs}.
 */
const kTokenBucketScript = `
local rate = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
local state = redis.call("HMGET", KEYS[1], "t", "ts")
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if not tokens then tokens = burst; ts = now end
if now > ts then
  tokens = math.min(burst, tokens + (now - ts) * rate / 1000)
  ts = now
end
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) * 1000 / rate)
end
redis.call("HSET", KEYS[1], "t", tostring(tokens), "ts", tostring(ts))
redis.call("PEXPIRE", KEYS[1], math.ceil(burst * 1000 / rate) + 1000)
return {allowed, retry}`;

export interface RealtimeRateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

export async function consumeRealtimeRate(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: {
    scope: string;
    id: string;
    ratePerSec: number;
    burst?: number;
    cost?: number;
    nowMs?: number;
  }
): Promise<RealtimeRateLimitResult> {
  const burst = params.burst ?? Math.max(1, params.ratePerSec);
  const [allowed, retry] = (await ctx.redis.eval(
    kTokenBucketScript,
    1,
    ctx.keys.rateLimit(params.scope, params.id),
    String(params.ratePerSec),
    String(burst),
    String(params.cost ?? 1),
    String(params.nowMs ?? Date.now())
  )) as [number, number];
  return { allowed: allowed === 1, retryAfterMs: retry };
}

/**
 * In-process token bucket for limits that only one node enforces (per
 * connection), avoiding a Redis round trip per message.
 */
export class LocalTokenBucket {
  private tokens: number;
  private ts: number;

  constructor(
    private ratePerSec: number,
    private burst: number = Math.max(1, ratePerSec),
    now = Date.now()
  ) {
    this.tokens = burst;
    this.ts = now;
  }

  setRate(ratePerSec: number, burst = Math.max(1, ratePerSec)) {
    this.ratePerSec = ratePerSec;
    this.burst = burst;
    this.tokens = Math.min(this.tokens, burst);
  }

  consume(cost = 1, now = Date.now()): RealtimeRateLimitResult {
    if (now > this.ts) {
      this.tokens = Math.min(
        this.burst,
        this.tokens + ((now - this.ts) * this.ratePerSec) / 1000
      );
      this.ts = now;
    }

    if (this.tokens >= cost) {
      this.tokens -= cost;
      return { allowed: true, retryAfterMs: 0 };
    }

    return {
      allowed: false,
      retryAfterMs: Math.ceil(((cost - this.tokens) * 1000) / this.ratePerSec),
    };
  }
}

/**
 * Connection slots: sorted set of connectionId -> lease expiry ms. Nodes renew
 * leases for live connections, so a crashed node's slots free themselves.
 * ARGV: connectionId, limit, nowMs, leaseMs. Returns 1 if admitted.
 */
const kAcquireSlotScript = `
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[3])
if not redis.call("ZSCORE", KEYS[1], ARGV[1]) then
  if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
end
redis.call("ZADD", KEYS[1], tonumber(ARGV[3]) + tonumber(ARGV[4]), ARGV[1])
redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[4]))
return 1`;

export const kRealtimeConnectionLeaseMs = 90_000;

export async function acquireRealtimeConnectionSlot(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: {
    scope: string;
    id: string;
    connectionId: string;
    limit: number;
    nowMs?: number;
    leaseMs?: number;
  }
) {
  const result = await ctx.redis.eval(
    kAcquireSlotScript,
    1,
    ctx.keys.connectionCount(params.scope, params.id),
    params.connectionId,
    String(params.limit),
    String(params.nowMs ?? Date.now()),
    String(params.leaseMs ?? kRealtimeConnectionLeaseMs)
  );
  return result === 1;
}

export async function releaseRealtimeConnectionSlot(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: { scope: string; id: string; connectionId: string }
) {
  await ctx.redis.zrem(
    ctx.keys.connectionCount(params.scope, params.id),
    params.connectionId
  );
}

/** Extends leases for live connections; call well within the lease. */
export async function renewRealtimeConnectionSlots(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  slots: { scope: string; id: string; connectionId: string }[],
  params: { nowMs?: number; leaseMs?: number } = {}
) {
  if (!slots.length) return;
  const leaseMs = params.leaseMs ?? kRealtimeConnectionLeaseMs;
  const until = (params.nowMs ?? Date.now()) + leaseMs;
  const pipeline = ctx.redis.pipeline();
  for (const slot of slots) {
    const key = ctx.keys.connectionCount(slot.scope, slot.id);
    pipeline.zadd(key, "XX", until, slot.connectionId);
    pipeline.pexpire(key, leaseMs);
  }

  await pipeline.exec();
}
