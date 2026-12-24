import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kEmptyRealtimeQuota } from "../../definitions/realtime.js";
import { makeRealtimeTestRedis } from "../../vitest/realtime.js";
import {
  msUntilUtcMidnight,
  RealtimeQuotaGuard,
  remainingRealtimePublishes,
} from "../quota.js";
import { flushRealtimeUsage, realtimeUsageDay, RealtimeUsageMeter } from "../usage.js";

describe("realtime quota guard", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });
  afterAll(async () => {
    await redis.close();
  });

  const quota = (overrides: Partial<typeof kEmptyRealtimeQuota>) => ({
    ...kEmptyRealtimeQuota,
    ...overrides,
  });
  const projectId = () => `p_${uuidv7()}`;

  it("counts flushed usage, this node's unflushed usage and its own admissions", async () => {
    const id = projectId();
    const day = realtimeUsageDay();
    await flushRealtimeUsage(redis, [
      { projectId: id, day, counters: { publishes: 5 }, peakConnections: 0 },
    ]);
    const meter = new RealtimeUsageMeter();
    meter.add(id, "publishes", 3);
    expect(meter.peek(id)).toEqual({ publishes: 3 });

    let now = Date.now();
    const guard = new RealtimeQuotaGuard(redis, {
      cacheMs: 1_000,
      now: () => now,
      pending: (projectId, d) => meter.peek(projectId, d),
    });
    const limit = quota({ dailyPublishes: 10 });
    // 5 flushed + 3 pending leaves two.
    expect((await guard.checkPublish(id, limit)).ok).toBe(true);
    expect((await guard.checkPublish(id, limit)).ok).toBe(true);
    const denied = await guard.checkPublish(id, limit);
    expect(denied.ok).toBe(false);
    expect(!denied.ok && denied.retryAfterMs).toBe(msUntilUtcMidnight(now));

    // Other nodes' flushes show up at the next refresh, not before.
    await flushRealtimeUsage(redis, [
      { projectId: id, day, counters: { publishes: 100 }, peakConnections: 0 },
    ]);
    expect((await guard.checkPublish(id, quota({ dailyPublishes: 1_000 }))).ok).toBe(true);
    now += 1_001;
    expect((await guard.checkPublish(id, quota({ dailyPublishes: 100 }))).ok).toBe(false);
  });

  it("has no cost without limits, and zero blocks everything", async () => {
    const id = projectId();
    const guard = new RealtimeQuotaGuard(redis);
    expect((await guard.checkPublish(id, kEmptyRealtimeQuota)).ok).toBe(true);
    expect((await guard.checkConnection(id, kEmptyRealtimeQuota)).ok).toBe(true);
    expect((await guard.checkPublish(id, quota({ dailyPublishes: 0 }))).ok).toBe(false);
    expect((await guard.checkConnection(id, quota({ dailyConnectionMinutes: 0 }))).ok).toBe(false);
    expect(await remainingRealtimePublishes(redis, id, kEmptyRealtimeQuota)).toBe(Infinity);
    expect(await remainingRealtimePublishes(redis, id, quota({ dailyPublishes: 4 }))).toBe(4);
  });

  it("refuses connections once connection time reaches the limit", async () => {
    const id = projectId();
    const day = realtimeUsageDay();
    await flushRealtimeUsage(redis, [
      { projectId: id, day, counters: { connectionMs: 59_999 }, peakConnections: 0 },
    ]);
    const guard = new RealtimeQuotaGuard(redis, { cacheMs: 0 });
    const limit = quota({ dailyConnectionMinutes: 1 });
    expect((await guard.checkConnection(id, limit)).ok).toBe(true);
    await flushRealtimeUsage(redis, [
      { projectId: id, day, counters: { connectionMs: 1 }, peakConnections: 0 },
    ]);
    expect((await guard.checkConnection(id, limit)).ok).toBe(false);
  });
});
