import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import {
  createRedisClient,
  waitForRedisReady,
} from "fimidx-core/db/fimidx.redis";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import {
  flushRealtimeUsage,
  realtimeUsageDay,
  type RealtimeUsageDelta,
} from "fimidx-core/realtime/usage";
import { setRealtimeQuota } from "fimidx-core/serverHelpers/realtime/realtimeQuota";
import { syncRealtimeUsageToStore } from "fimidx-core/serverHelpers/realtime/realtimeUsage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addRealtimeRuleEndpoint } from "../addRealtimeRuleEndpoint";
import { getRealtimeUsageEndpoint } from "../getRealtimeUsageEndpoint";
import {
  call,
  outcome,
  seedRealtimeTestOrg,
} from "./realtimeEndpointTestUtils";

const kDayMs = 24 * 60 * 60 * 1000;

describe("realtime usage endpoint", () => {
  const keys = new RealtimeRedisKeys(getRedisConfig().keyPrefix);
  const today = realtimeUsageDay();
  const threeDaysAgo = realtimeUsageDay(Date.now() - 3 * kDayMs);
  let projectA: string;
  let projectB: string;
  let reader: IClientToken;
  let readerB: IClientToken;
  let others: IClientToken[];
  let redis: ReturnType<typeof createRedisClient>;
  const ownedDays: { projectId: string; day: string }[] = [];

  const delta = (
    projectId: string,
    day: string,
    counters: RealtimeUsageDelta["counters"],
    peakConnections = 0,
  ): RealtimeUsageDelta => ({ projectId, day, counters, peakConnections });

  async function flush(...deltas: RealtimeUsageDelta[]) {
    for (const d of deltas) ownedDays.push({ projectId: d.projectId, day: d.day });
    const result = await flushRealtimeUsage({ redis, keys }, deltas);
    expect(result.unflushed).toEqual([]);
  }

  beforeAll(async () => {
    const org = await seedRealtimeTestOrg();
    ({ projectA, projectB } = org);
    const { realtime } = kFimidxPermissions;
    const configurer = await org.token([realtime.configure]);
    reader = await org.token([realtime.read]);
    readerB = await org.token([realtime.read], projectB);
    others = [
      configurer,
      await org.token([realtime.publish]),
      await org.token([realtime.kick]),
    ];
    // Usage is stored against a project's group, found through its rules.
    await call(addRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      pattern: "doc:*",
    });
    redis = createRedisClient({ name: "realtime-usage-endpoint-test" });
    await waitForRedisReady(redis);
  });

  afterAll(async () => {
    // Only this run's project-days (the project IDs are unique per run).
    for (const { projectId, day } of ownedDays) {
      await redis.del(keys.usage(projectId, day));
      await redis.zrem(keys.usageDays(), `${day}|${projectId}`);
    }
    redis?.disconnect();
  });

  it("returns the totals nodes published, per project", async () => {
    await flush(
      delta(
        projectA,
        threeDaysAgo,
        { connections: 4, connectionMs: 180_000, publishes: 10, messagesIn: 12 },
        3,
      ),
      delta(
        projectA,
        today,
        {
          connections: 2,
          connectionMs: 90_000,
          publishes: 5,
          messagesIn: 7,
          messagesOut: 20,
          bytesIn: 700,
          bytesOut: 2_000,
        },
        2,
      ),
      // Another project's numbers must never show up.
      delta(projectB, today, { publishes: 999, connections: 99 }, 99),
    );

    const a = await call(getRealtimeUsageEndpoint, reader, {
      projectId: projectA,
    });
    expect(a.days).toEqual([
      expect.objectContaining({
        day: threeDaysAgo,
        connections: 4,
        connectionMs: 180_000,
        connectionMinutes: 3,
        publishes: 10,
        messagesIn: 12,
        peakConnections: 3,
      }),
      expect.objectContaining({
        day: today,
        connections: 2,
        connectionMinutes: 1.5,
        publishes: 5,
        messagesIn: 7,
        messagesOut: 20,
        bytesIn: 700,
        bytesOut: 2_000,
        peakConnections: 2,
      }),
    ]);

    const b = await call(getRealtimeUsageEndpoint, readerB, {
      projectId: projectB,
    });
    expect(b.days).toEqual([
      expect.objectContaining({ day: today, publishes: 999, connections: 99 }),
    ]);
  });

  it("returns the project's own quota, defaulting to none", async () => {
    const empty = {
      maxConnections: null,
      messagesPerSec: null,
      bytesPerSec: null,
      dailyPublishes: null,
      dailyConnectionMinutes: null,
    };
    expect((await call(getRealtimeUsageEndpoint, reader, { projectId: projectA })).quota).toEqual(empty);

    await setRealtimeQuota({
      projectId: projectA,
      quota: { dailyPublishes: 100, maxConnections: 5 },
      notify: false,
    });
    expect((await call(getRealtimeUsageEndpoint, reader, { projectId: projectA })).quota).toEqual({
      ...empty,
      dailyPublishes: 100,
      maxConnections: 5,
    });
    // Another project's quota is its own.
    expect((await call(getRealtimeUsageEndpoint, readerB, { projectId: projectB })).quota).toEqual(empty);

    await setRealtimeQuota({ projectId: projectA, quota: {}, notify: false });
    expect((await call(getRealtimeUsageEndpoint, reader, { projectId: projectA })).quota).toEqual(empty);
  });

  it("filters by day range", async () => {
    const only = await call(getRealtimeUsageEndpoint, reader, {
      projectId: projectA,
      fromDay: today,
      toDay: today,
    });
    expect(only.days.map((d) => d.day)).toEqual([today]);

    const none = await call(getRealtimeUsageEndpoint, reader, {
      projectId: projectA,
      fromDay: realtimeUsageDay(Date.now() - 10 * kDayMs),
      toDay: realtimeUsageDay(Date.now() - 8 * kDayMs),
    });
    expect(none.days).toEqual([]);
  });

  it("shows today's live totals ahead of the stored copy", async () => {
    const since = Date.now() - 5 * kDayMs;
    expect(await syncRealtimeUsageToStore({ ctx: { redis, keys }, sinceMs: since }))
      .toBeGreaterThanOrEqual(2);

    // More traffic arrives after the sync; the page shows it right away.
    await flush(delta(projectA, today, { publishes: 2, connections: 1 }, 5));
    const live = await call(getRealtimeUsageEndpoint, reader, {
      projectId: projectA,
    });
    expect(live.days.find((d) => d.day === today)).toMatchObject({
      publishes: 7,
      connections: 3,
      peakConnections: 5,
    });

    // Once Redis has dropped a day, the stored copy is what's shown, and an
    // index entry without totals doesn't blank it.
    await redis.del(keys.usage(projectA, threeDaysAgo));
    const afterExpiry = await call(getRealtimeUsageEndpoint, reader, {
      projectId: projectA,
    });
    expect(afterExpiry.days.find((d) => d.day === threeDaysAgo)).toMatchObject({
      publishes: 10,
      connections: 4,
      connectionMinutes: 3,
    });
  });

  it("requires realtime:read on the project and a valid range", async () => {
    for (const token of others) {
      expect(
        await outcome(
          call(getRealtimeUsageEndpoint, token, { projectId: projectA }),
        ),
      ).toBe(403);
    }
    expect(
      await outcome(
        call(getRealtimeUsageEndpoint, readerB, { projectId: projectA }),
      ),
    ).toBe(403);
    expect(
      await outcome(
        call(getRealtimeUsageEndpoint, reader, { projectId: projectB }),
      ),
    ).toBe(403);
    for (const body of [
      { fromDay: "2026-1-1" },
      { fromDay: today, toDay: threeDaysAgo },
    ]) {
      expect(
        await outcome(
          call(getRealtimeUsageEndpoint, reader, {
            projectId: projectA,
            ...body,
          }),
        ),
      ).toBe("invalid");
    }
  });
});
