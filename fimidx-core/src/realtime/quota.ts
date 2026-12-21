import type { Redis } from "ioredis";
import type { IRealtimeQuota } from "../definitions/realtime.js";
import type { RealtimeRedisKeys } from "./redisKeys.js";
import { realtimeUsageDay } from "./usage.js";

type Ctx = { redis: Redis; keys: RealtimeRedisKeys };

const kDayMs = 24 * 60 * 60 * 1000;

/** Milliseconds until the next 00:00 UTC, when daily quotas reset. */
export function msUntilUtcMidnight(nowMs = Date.now()) {
  return kDayMs - (nowMs % kDayMs);
}

export type RealtimeQuotaDecision =
  | { ok: true }
  | { ok: false; retryAfterMs: number };

interface DailyCounters {
  publishes: number;
  connectionMs: number;
}

/** Today's totals as Redis has them, i.e. everything nodes have flushed. */
export async function readRealtimeDailyCounters(
  ctx: Ctx,
  projectId: string,
  day: string,
): Promise<DailyCounters> {
  const [publishes, connectionMs] = await ctx.redis.hmget(
    ctx.keys.usage(projectId, day),
    "publishes",
    "connectionMs",
  );
  return {
    publishes: Number(publishes ?? 0),
    connectionMs: Number(connectionMs ?? 0),
  };
}

/**
 * How many more publishes today's quota allows, counting everything flushed
 * so far (not cached). `Infinity` without a daily limit.
 */
export async function remainingRealtimePublishes(
  ctx: Ctx,
  projectId: string,
  quota: IRealtimeQuota,
  nowMs = Date.now(),
) {
  if (quota.dailyPublishes === null) return Infinity;
  const { publishes } = await readRealtimeDailyCounters(
    ctx,
    projectId,
    realtimeUsageDay(nowMs),
  );
  return Math.max(0, quota.dailyPublishes - publishes);
}

interface Entry extends DailyCounters {
  at: number;
  /** Publishes this node admitted since `at`, not yet in Redis. */
  admitted: number;
}

/**
 * Enforces daily quotas on a socket node without a Redis read per frame.
 * The base is Redis totals plus this node's unflushed counts, refreshed every
 * `cacheMs`; publishes admitted since then are counted locally. Other nodes'
 * traffic is only seen at the next refresh, so the quota can be overshot by
 * about (nodes * rate * (cacheMs + flush interval)). It is a cap on spend, not
 * a hard transaction.
 */
export class RealtimeQuotaGuard {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<Entry>>();
  private readonly cacheMs: number;
  private readonly now: () => number;

  constructor(
    private readonly ctx: Ctx,
    options: {
      cacheMs?: number;
      now?: () => number;
      /** This node's unflushed counters, e.g. `RealtimeUsageMeter.peek`. */
      pending?: (projectId: string, day: string) => Partial<DailyCounters>;
    } = {},
    private readonly pending = options.pending,
  ) {
    this.cacheMs = options.cacheMs ?? 2_000;
    this.now = options.now ?? Date.now;
  }

  private async entry(projectId: string): Promise<Entry> {
    const nowMs = this.now();
    const day = realtimeUsageDay(nowMs);
    const key = `${day}|${projectId}`;
    const cached = this.entries.get(key);
    if (cached && nowMs - cached.at < this.cacheMs) return cached;

    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = (async () => {
      const stored = await readRealtimeDailyCounters(this.ctx, projectId, day);
      const local = this.pending?.(projectId, day) ?? {};
      const entry: Entry = {
        publishes: stored.publishes + (local.publishes ?? 0),
        connectionMs: stored.connectionMs + (local.connectionMs ?? 0),
        at: this.now(),
        admitted: 0,
      };
      this.entries.set(key, entry);
      if (this.entries.size > 2_000) this.prune();
      return entry;
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  private prune() {
    const nowMs = this.now();
    for (const [key, entry] of this.entries) {
      if (nowMs - entry.at >= this.cacheMs) this.entries.delete(key);
    }
  }

  /** Admits one publish if today's quota has room, and counts it. */
  async checkPublish(
    projectId: string,
    quota: IRealtimeQuota,
  ): Promise<RealtimeQuotaDecision> {
    if (quota.dailyPublishes === null) return { ok: true };
    const entry = await this.entry(projectId);
    if (entry.publishes + entry.admitted + 1 > quota.dailyPublishes) {
      return { ok: false, retryAfterMs: msUntilUtcMidnight(this.now()) };
    }
    entry.admitted++;
    return { ok: true };
  }

  /** Whether a new connection may open, given connection time used today. */
  async checkConnection(
    projectId: string,
    quota: IRealtimeQuota,
  ): Promise<RealtimeQuotaDecision> {
    if (quota.dailyConnectionMinutes === null) return { ok: true };
    const entry = await this.entry(projectId);
    if (entry.connectionMs >= quota.dailyConnectionMinutes * 60_000) {
      return { ok: false, retryAfterMs: msUntilUtcMidnight(this.now()) };
    }
    return { ok: true };
  }
}
