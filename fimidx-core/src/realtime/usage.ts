import type { Redis } from "ioredis";
import type { RealtimeRedisKeys } from "./redisKeys.js";

/** Summed per project per UTC day. `peakConnections` is a max instead. */
export const kRealtimeUsageCounters = [
  "connectionMs",
  "connections",
  "messagesIn",
  "bytesIn",
  "messagesOut",
  "bytesOut",
  "publishes",
] as const;

export type RealtimeUsageCounter = (typeof kRealtimeUsageCounters)[number];

export type RealtimeUsageTotals = Record<RealtimeUsageCounter, number> & {
  peakConnections: number;
};

export interface RealtimeUsageDelta {
  projectId: string;
  /** UTC `YYYY-MM-DD`. */
  day: string;
  counters: Partial<Record<RealtimeUsageCounter, number>>;
  peakConnections: number;
}

const kDayMs = 24 * 60 * 60 * 1000;

/** Redis keeps daily totals this long; the store keeps them after that. */
export const kRealtimeUsageRedisTtlMs = 8 * kDayMs;

export function realtimeUsageDay(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function emptyRealtimeUsageTotals(): RealtimeUsageTotals {
  return {
    connectionMs: 0,
    connections: 0,
    messagesIn: 0,
    bytesIn: 0,
    messagesOut: 0,
    bytesOut: 0,
    publishes: 0,
    peakConnections: 0,
  };
}

/**
 * Per-node usage accumulator. Counts stay in memory and are taken in batches
 * for `flushRealtimeUsage`, so hot paths never touch Redis. Connection time is
 * split at UTC midnight.
 */
export class RealtimeUsageMeter {
  private pending = new Map<string, RealtimeUsageDelta>();
  private readonly open = new Map<string, { count: number; since: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  connectionOpened(projectId: string) {
    const now = this.now();
    this.accrue(projectId, now);
    const open = this.open.get(projectId);
    if (open) open.count++;
    else this.open.set(projectId, { count: 1, since: now });
    this.add(projectId, "connections", 1, now);
  }

  connectionClosed(projectId: string) {
    const now = this.now();
    this.accrue(projectId, now);
    const open = this.open.get(projectId);
    if (!open) return;
    open.count--;
    if (open.count <= 0) this.open.delete(projectId);
  }

  /** `count` is the cluster-wide number of connections for the project. */
  observeConnections(projectId: string, count: number) {
    const delta = this.delta(projectId, this.now());
    delta.peakConnections = Math.max(delta.peakConnections, count);
  }

  add(
    projectId: string,
    counter: RealtimeUsageCounter,
    amount: number,
    now = this.now(),
  ) {
    if (amount <= 0) return;
    const delta = this.delta(projectId, now);
    delta.counters[counter] = (delta.counters[counter] ?? 0) + amount;
  }

  /** Takes everything recorded so far, including open connection time. */
  take(): RealtimeUsageDelta[] {
    const now = this.now();
    for (const projectId of this.open.keys()) this.accrue(projectId, now);
    const deltas = [...this.pending.values()];
    this.pending = new Map();
    return deltas;
  }

  /** Counters recorded but not yet taken for `day` (UTC, default today). */
  peek(projectId: string, day = realtimeUsageDay(this.now())) {
    return this.pending.get(`${day}|${projectId}`)?.counters ?? {};
  }

  /** Puts back deltas whose flush failed so the next flush retries them. */
  restore(deltas: RealtimeUsageDelta[]) {
    for (const delta of deltas) {
      const into = this.deltaFor(delta.projectId, delta.day);
      into.peakConnections = Math.max(
        into.peakConnections,
        delta.peakConnections,
      );
      for (const [counter, amount] of Object.entries(delta.counters)) {
        const key = counter as RealtimeUsageCounter;
        into.counters[key] = (into.counters[key] ?? 0) + (amount ?? 0);
      }
    }
  }

  private accrue(projectId: string, now: number) {
    const open = this.open.get(projectId);
    if (!open) return;
    while (open.since < now) {
      const midnight = Date.parse(`${realtimeUsageDay(open.since)}T00:00:00Z`);
      const until = Math.min(now, midnight + kDayMs);
      this.add(
        projectId,
        "connectionMs",
        open.count * (until - open.since),
        open.since,
      );
      open.since = until;
    }
  }

  private delta(projectId: string, now: number) {
    return this.deltaFor(projectId, realtimeUsageDay(now));
  }

  private deltaFor(projectId: string, day: string) {
    const key = `${day}|${projectId}`;
    let delta = this.pending.get(key);
    if (!delta) {
      delta = { projectId, day, counters: {}, peakConnections: 0 };
      this.pending.set(key, delta);
    }
    return delta;
  }
}

/** ARGV: ttlMs, peak, then counter/amount pairs. */
const kFlushUsageScript = `
for i = 3, #ARGV, 2 do
  redis.call("HINCRBY", KEYS[1], ARGV[i], ARGV[i + 1])
end
local peak = tonumber(ARGV[2])
if peak > tonumber(redis.call("HGET", KEYS[1], "peakConnections") or "0") then
  redis.call("HSET", KEYS[1], "peakConnections", peak)
end
redis.call("PEXPIRE", KEYS[1], ARGV[1])
return 1`;

const daysMember = (delta: { day: string; projectId: string }) =>
  `${delta.day}|${delta.projectId}`;

/**
 * Adds deltas to the shared daily totals. Stops at the first Redis error and
 * returns the deltas not yet added, so callers can retry just those.
 */
export async function flushRealtimeUsage(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  deltas: RealtimeUsageDelta[],
): Promise<{ unflushed: RealtimeUsageDelta[]; error?: unknown }> {
  for (let i = 0; i < deltas.length; i++) {
    const delta = deltas[i];
    const args: string[] = [];
    for (const [counter, amount] of Object.entries(delta.counters)) {
      if (amount) args.push(counter, String(Math.round(amount)));
    }
    if (!args.length && !delta.peakConnections) continue;
    try {
      // Index first: it is idempotent, so a retry after a failed add is safe.
      await ctx.redis.zadd(
        ctx.keys.usageDays(),
        Date.parse(`${delta.day}T00:00:00Z`),
        daysMember(delta),
      );
      await ctx.redis.eval(
        kFlushUsageScript,
        1,
        ctx.keys.usage(delta.projectId, delta.day),
        String(kRealtimeUsageRedisTtlMs),
        String(delta.peakConnections),
        ...args,
      );
    } catch (error) {
      return { unflushed: deltas.slice(i), error };
    }
  }
  return { unflushed: [] };
}

export async function readRealtimeUsage(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: { projectId: string; day: string },
): Promise<RealtimeUsageTotals> {
  const raw = await ctx.redis.hgetall(
    ctx.keys.usage(params.projectId, params.day),
  );
  const totals = emptyRealtimeUsageTotals();
  for (const field of Object.keys(totals) as (keyof RealtimeUsageTotals)[]) {
    totals[field] = Number(raw[field] ?? 0);
  }
  return totals;
}

/** Project-days with usage since `sinceMs`, oldest first. */
export async function listRealtimeUsageDays(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: { sinceMs: number; nowMs?: number },
) {
  const nowMs = params.nowMs ?? Date.now();
  await ctx.redis.zremrangebyscore(
    ctx.keys.usageDays(),
    "-inf",
    `(${nowMs - kRealtimeUsageRedisTtlMs}`,
  );
  const members = await ctx.redis.zrangebyscore(
    ctx.keys.usageDays(),
    params.sinceMs,
    "+inf",
  );
  return members.map((member) => {
    const sep = member.indexOf("|");
    return { day: member.slice(0, sep), projectId: member.slice(sep + 1) };
  });
}
