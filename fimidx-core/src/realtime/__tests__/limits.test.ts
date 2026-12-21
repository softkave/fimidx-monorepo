import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { makeRealtimeTestRedis } from "../../vitest/realtime.js";
import {
  acquireRealtimeConnectionSlot,
  consumeRealtimeRate,
  consumeRealtimeRates,
  kRealtimeConnectionLeaseMs,
  LocalTokenBucket,
  releaseRealtimeConnectionSlot,
  renewRealtimeConnectionSlots,
} from "../limits.js";

describe("realtime limits", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis.close();
  });

  it("refills a Redis token bucket over time", async () => {
    const id = uuidv7();
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(
        (await consumeRealtimeRate(redis, { scope: "t", id, ratePerSec: 5, nowMs: now })).allowed
      ).toBe(true);
    }

    const denied = await consumeRealtimeRate(redis, { scope: "t", id, ratePerSec: 5, nowMs: now });
    expect(denied).toEqual({ allowed: false, retryAfterMs: 200 });
    expect(
      (await consumeRealtimeRate(redis, { scope: "t", id, ratePerSec: 5, nowMs: now + 200 })).allowed
    ).toBe(true);
  });

  it("consumes several buckets all-or-nothing", async () => {
    const user = { scope: "user", id: uuidv7(), ratePerSec: 2 };
    const project = { scope: "project", id: uuidv7(), ratePerSec: 10 };
    const now = 2_000_000;

    expect((await consumeRealtimeRates(redis, [user, project], now)).allowed).toBe(true);
    expect((await consumeRealtimeRates(redis, [user, project], now)).allowed).toBe(true);
    const denied = await consumeRealtimeRates(redis, [user, project], now);
    expect(denied).toEqual({ allowed: false, retryAfterMs: 500, deniedScope: "user" });

    // The denied request did not spend project tokens: 8 remain.
    for (let i = 0; i < 8; i++) {
      expect((await consumeRealtimeRates(redis, [project], now)).allowed).toBe(true);
    }
    expect((await consumeRealtimeRates(redis, [project], now)).deniedScope).toBe("project");
  });

  it("charges byte costs and admits one oversized message from a full bucket", async () => {
    const bytes = { scope: "bytes", id: uuidv7(), ratePerSec: 1_000 };
    const now = 3_000_000;
    expect((await consumeRealtimeRates(redis, [{ ...bytes, cost: 600 }], now)).allowed).toBe(true);
    const denied = await consumeRealtimeRates(redis, [{ ...bytes, cost: 600 }], now);
    expect(denied).toMatchObject({ allowed: false, retryAfterMs: 200 });

    const big = { scope: "bytes", id: uuidv7(), ratePerSec: 1_000 };
    expect((await consumeRealtimeRates(redis, [{ ...big, cost: 5_000 }], now)).allowed).toBe(true);
    expect((await consumeRealtimeRates(redis, [{ ...big, cost: 1 }], now)).allowed).toBe(false);
  });

  it("bounds connection slots and frees them on release or lease expiry", async () => {
    const id = uuidv7();
    const now = 4_000_000;
    const slot = (connectionId: string, nowMs = now) =>
      acquireRealtimeConnectionSlot(redis, { scope: "user", id, limit: 2, connectionId, nowMs });

    expect(await slot("a")).toBe(true);
    expect(await slot("b")).toBe(true);
    expect(await slot("c")).toBe(false);
    // Re-acquiring a held slot is idempotent.
    expect(await slot("a")).toBe(true);

    await releaseRealtimeConnectionSlot(redis, { scope: "user", id, connectionId: "a" });
    expect(await slot("c")).toBe(true);

    // "b" stops renewing (its node died); "c" keeps renewing.
    const later = now + kRealtimeConnectionLeaseMs - 1_000;
    await renewRealtimeConnectionSlots(redis, [{ scope: "user", id, connectionId: "c" }], { nowMs: later });
    expect(await slot("d", now + kRealtimeConnectionLeaseMs + 1)).toBe(true);
    expect(await slot("e", now + kRealtimeConnectionLeaseMs + 1)).toBe(false);
  });

  it("keeps an in-process bucket in step with rate changes", () => {
    const bucket = new LocalTokenBucket(2, 2, 0);
    expect(bucket.consume(1, 0).allowed).toBe(true);
    expect(bucket.consume(1, 0).allowed).toBe(true);
    expect(bucket.consume(1, 0)).toEqual({ allowed: false, retryAfterMs: 500 });
    bucket.setRate(10);
    expect(bucket.consume(1, 100).allowed).toBe(true);
  });
});
