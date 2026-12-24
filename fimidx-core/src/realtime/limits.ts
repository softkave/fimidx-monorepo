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
 * Several token buckets consumed all-or-nothing, so a denial by one bucket
 * doesn't spend tokens from the others. KEYS: one hash per bucket.
 * ARGV: nowMs, then (rate, burst, cost) per bucket.
 * Returns {allowed, retryAfterMs, deniedIndex (1-based, 0 when allowed)}.
 * A single message larger than the burst is admitted from a full bucket.
 */
const kMultiTokenBucketScript = `
local now = tonumber(ARGV[1])
local state = {}
for i = 1, #KEYS do
  local rate = tonumber(ARGV[2 + (i - 1) * 3])
  local burst = tonumber(ARGV[3 + (i - 1) * 3])
  local cost = tonumber(ARGV[4 + (i - 1) * 3])
  if cost > burst then burst = cost end
  local saved = redis.call("HMGET", KEYS[i], "t", "ts")
  local tokens = tonumber(saved[1])
  local ts = tonumber(saved[2])
  if not tokens then tokens = burst; ts = now end
  if now > ts then
    tokens = math.min(burst, tokens + (now - ts) * rate / 1000)
    ts = now
  end
  if tokens < cost then
    return {0, math.ceil((cost - tokens) * 1000 / rate), i}
  end
  state[i] = {tokens - cost, ts, math.ceil(burst * 1000 / rate) + 1000}
end
for i = 1, #KEYS do
  redis.call("HSET", KEYS[i], "t", tostring(state[i][1]), "ts", tostring(state[i][2]))
  redis.call("PEXPIRE", KEYS[i], state[i][3])
end
return {1, 0, 0}`;

export interface RealtimeRateBucket {
  scope: string;
  id: string;
  ratePerSec: number;
  burst?: number;
  cost?: number;
}

export interface RealtimeMultiRateLimitResult extends RealtimeRateLimitResult {
  /** The bucket that denied the request. */
  deniedScope?: string;
}

/** One round trip for every distributed limit on a request. */
export async function consumeRealtimeRates(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  buckets: RealtimeRateBucket[],
  nowMs = Date.now()
): Promise<RealtimeMultiRateLimitResult> {
  if (!buckets.length) {
    return { allowed: true, retryAfterMs: 0 };
  }

  const args: string[] = [String(nowMs)];
  for (const bucket of buckets) {
    args.push(
      String(bucket.ratePerSec),
      String(bucket.burst ?? Math.max(1, bucket.ratePerSec)),
      String(bucket.cost ?? 1)
    );
  }

  const [allowed, retry, deniedIndex] = (await ctx.redis.eval(
    kMultiTokenBucketScript,
    buckets.length,
    ...buckets.map((bucket) => ctx.keys.rateLimit(bucket.scope, bucket.id)),
    ...args
  )) as [number, number, number];
  return {
    allowed: allowed === 1,
    retryAfterMs: retry,
    ...(deniedIndex > 0 ? { deniedScope: buckets[deniedIndex - 1].scope } : {}),
  };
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
 * ARGV: connectionId, limit, nowMs, leaseMs. Returns the slots held after
 * admitting, or 0 if full.
 */
const kAcquireSlotScript = `
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[3])
if not redis.call("ZSCORE", KEYS[1], ARGV[1]) then
  if redis.call("ZCARD", KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
end
redis.call("ZADD", KEYS[1], tonumber(ARGV[3]) + tonumber(ARGV[4]), ARGV[1])
redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[4]))
return redis.call("ZCARD", KEYS[1])`;

export const kRealtimeConnectionLeaseMs = 90_000;

export async function acquireRealtimeConnectionSlot(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: Parameters<typeof acquireRealtimeConnectionSlotCount>[1]
) {
  return (await acquireRealtimeConnectionSlotCount(ctx, params)) > 0;
}

/** Like `acquireRealtimeConnectionSlot`, returning the slots now held (0 if full). */
export async function acquireRealtimeConnectionSlotCount(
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
  return Number(result);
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
