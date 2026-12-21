import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { makeRealtimeTestRedis } from "../../vitest/realtime.js";
import { acquireRealtimeConnectionSlotCount } from "../limits.js";
import {
  flushRealtimeUsage,
  listRealtimeUsageDays,
  readRealtimeUsage,
  RealtimeUsageMeter,
} from "../usage.js";

describe("realtime usage", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis.close();
  });

  it("splits connection time across UTC days", () => {
    let now = Date.parse("2026-12-20T23:59:00Z");
    const meter = new RealtimeUsageMeter(() => now);
    meter.connectionOpened("p");
    meter.connectionOpened("p");
    now += 30_000;
    meter.connectionClosed("p");
    now += 60_000;
    expect(meter.take()).toEqual([
      {
        projectId: "p",
        day: "2026-12-20",
        // Two for 30s, then one until midnight.
        counters: { connections: 2, connectionMs: 90_000 },
        peakConnections: 0,
      },
      {
        projectId: "p",
        day: "2026-12-21",
        counters: { connectionMs: 30_000 },
        peakConnections: 0,
      },
    ]);

    // The last connection keeps accruing until it closes.
    now += 10_000;
    meter.connectionClosed("p");
    now += 10_000;
    expect(meter.take()).toEqual([
      expect.objectContaining({ counters: { connectionMs: 10_000 } }),
    ]);
    expect(meter.take()).toEqual([]);
  });

  it("adds deltas, keeps the peak as a max and retries what failed", async () => {
    const projectId = `p_${uuidv7()}`;
    const day = "2026-12-21";
    const meter = new RealtimeUsageMeter(() => Date.parse(`${day}T12:00:00Z`));
    meter.add(projectId, "messagesIn", 3);
    meter.add(projectId, "bytesIn", 120);
    meter.observeConnections(projectId, 4);
    meter.observeConnections(projectId, 2);
    expect((await flushRealtimeUsage(redis, meter.take())).unflushed).toEqual(
      [],
    );

    meter.add(projectId, "messagesIn", 2);
    meter.observeConnections(projectId, 3);
    const deltas = meter.take();
    const broken = {
      redis: Object.create(redis.redis, {
        eval: { value: () => Promise.reject(new Error("down")) },
      }),
      keys: redis.keys,
    };
    const failed = await flushRealtimeUsage(broken, deltas);
    expect(failed.unflushed).toEqual(deltas);
    meter.restore(failed.unflushed);
    expect((await flushRealtimeUsage(redis, meter.take())).unflushed).toEqual(
      [],
    );

    expect(await readRealtimeUsage(redis, { projectId, day })).toMatchObject({
      messagesIn: 5,
      bytesIn: 120,
      peakConnections: 4,
      connections: 0,
    });
    expect(
      await listRealtimeUsageDays(redis, {
        sinceMs: Date.parse(`${day}T00:00:00Z`),
        nowMs: Date.parse(`${day}T12:00:00Z`),
      }),
    ).toContainEqual({ day, projectId });
  });

  it("returns the slots held so nodes can report cluster-wide peaks", async () => {
    const id = uuidv7();
    const acquire = (connectionId: string) =>
      acquireRealtimeConnectionSlotCount(redis, {
        scope: "usage",
        id,
        connectionId,
        limit: 2,
      });
    expect(await acquire("c1")).toBe(1);
    expect(await acquire("c2")).toBe(2);
    expect(await acquire("c2")).toBe(2);
    expect(await acquire("c3")).toBe(0);
  });
});
