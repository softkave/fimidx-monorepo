import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  makeRealtimeTestProject,
  makeRealtimeTestRedis,
} from "../../vitest/realtime.js";
import {
  decodeRoomEnvelope,
  envelopeFrameFor,
  publishToRoom,
  RealtimePublishConflictError,
  RealtimePublishUncertainError,
  type RealtimeRoomEnvelope,
} from "../publish.js";

describe("realtime publish", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let sub: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  const received = new Map<string, RealtimeRoomEnvelope[]>();

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    sub = await makeRealtimeTestRedis("realtime-test-sub");
    sub.redis.on("pmessage", (_pattern, channel, message) => {
      const list = received.get(channel) ?? [];
      const envelope = decodeRoomEnvelope(message);
      if (envelope) list.push(envelope);
      received.set(channel, list);
    });
    await sub.redis.psubscribe(sub.keys.roomChannelPattern());
  });

  afterAll(async () => {
    await sub.close();
    await redis.close();
  });

  const server = { server: true as const };
  const user = (connectionId: string) => ({ sub: "u1", connectionId });

  async function waitFor(projectId: string, room: string, count: number) {
    const channel = redis.keys.roomChannel(projectId, room);
    await expect
      .poll(() => received.get(channel)?.length ?? 0, { timeout: 5_000 })
      .toBe(count);
    return received.get(channel)!;
  }

  it("delivers concurrent publishes in consecutive sequence order", async () => {
    const { projectId } = makeRealtimeTestProject();
    const room = "doc:1";
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        publishToRoom(redis, {
          projectId,
          room,
          event: "tick",
          data: { i },
          from: server,
        })
      )
    );
    const seqs = results.map((r) => ("seq" in r ? Number(r.seq) : -1));
    expect(new Set(seqs).size).toBe(200);
    expect(Math.min(...seqs)).toBe(1);
    expect(Math.max(...seqs)).toBe(200);

    const envelopes = await waitFor(projectId, room, 200);
    expect(envelopes.map((e) => Number(e.s))).toEqual(
      Array.from({ length: 200 }, (_, i) => i + 1)
    );
    expect(new Set(envelopes.map((e) => e.e)).size).toBe(1);
  });

  it("returns the original result for identical retries", async () => {
    const { projectId } = makeRealtimeTestProject();
    const input = {
      projectId,
      room: "doc:1",
      event: "comment",
      data: { text: "hi", n: 1 },
      from: user("c1"),
      publisher: "sub:u1",
      publishId: "p1",
    };
    const first = await publishToRoom(redis, input);
    await publishToRoom(redis, { ...input, publishId: "p2" });
    const retry = await publishToRoom(redis, input);
    expect(first).toMatchObject({ status: "published", seq: "1" });
    expect(retry).toEqual({ ...first, status: "duplicate" });

    // Delivered once per publish ID.
    const envelopes = await waitFor(projectId, "doc:1", 2);
    expect(envelopes.map((e) => e.s)).toEqual(["1", "2"]);

    // Same publish ID from another publisher or room is independent.
    expect(
      await publishToRoom(redis, { ...input, publisher: "sub:u2" })
    ).toMatchObject({ status: "published", seq: "3" });
    expect(
      await publishToRoom(redis, { ...input, room: "doc:2" })
    ).toMatchObject({ status: "published", seq: "1" });
  });

  it("rejects conflicting reuse of a publish ID", async () => {
    const { projectId } = makeRealtimeTestProject();
    const input = {
      projectId,
      room: "doc:1",
      event: "comment",
      data: { text: "hi" },
      from: user("c1"),
      publisher: "sub:u1",
      publishId: "p1",
    };
    await publishToRoom(redis, input);
    await expect(
      publishToRoom(redis, { ...input, data: { text: "changed" } })
    ).rejects.toBeInstanceOf(RealtimePublishConflictError);
    await expect(
      publishToRoom(redis, { ...input, event: "other" })
    ).rejects.toBeInstanceOf(RealtimePublishConflictError);
    await expect(
      publishToRoom(redis, { ...input, exclude: ["c9"] })
    ).rejects.toBeInstanceOf(RealtimePublishConflictError);
    // The conflict didn't consume a sequence number.
    expect(
      await redis.redis.hget(redis.keys.roomMeta(projectId, "doc:1"), "seq")
    ).toBe("1");
  });

  it("keeps dedupe results for 15 minutes", async () => {
    const { projectId } = makeRealtimeTestProject();
    await publishToRoom(redis, {
      projectId,
      room: "r",
      event: "e",
      data: 1,
      from: server,
      publisher: "token:t1",
      publishId: "p",
    });
    const ttl = await redis.redis.pttl(
      redis.keys.roomDedupe(projectId, "r", "token:t1", "p")
    );
    expect(ttl).toBeGreaterThan(15 * 60 * 1000 - 5_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
  });

  it("sends cursors to excluded connections and skips them for ephemeral events", async () => {
    const { projectId } = makeRealtimeTestProject();
    await publishToRoom(redis, {
      projectId,
      room: "doc:1",
      event: "comment",
      data: { a: 1 },
      from: user("c1"),
      exclude: ["c1"],
    });
    await publishToRoom(redis, {
      projectId,
      room: "doc:1",
      event: "cursor.move",
      data: { x: 1 },
      from: user("c1"),
      exclude: ["c1"],
      ephemeral: true,
    });
    const [sequenced, ephemeral] = await waitFor(projectId, "doc:1", 2);

    expect(envelopeFrameFor("doc:1", sequenced, "c1")).toEqual({
      op: "cursor",
      room: "doc:1",
      seq: "1",
    });
    expect(envelopeFrameFor("doc:1", sequenced, "c2")).toEqual({
      op: "message",
      room: "doc:1",
      event: "comment",
      data: { a: 1 },
      from: { sub: "u1", connectionId: "c1" },
      seq: "1",
    });

    expect(ephemeral.s).toBeUndefined();
    expect(envelopeFrameFor("doc:1", ephemeral, "c1")).toBeNull();
    expect(envelopeFrameFor("doc:1", ephemeral, "c2")).toMatchObject({
      op: "message",
      event: "cursor.move",
    });
    // Ephemeral events don't consume sequence numbers.
    expect(
      await redis.redis.hget(redis.keys.roomMeta(projectId, "doc:1"), "seq")
    ).toBe("1");
  });

  it("appends history with explicit seq IDs and trims by length and age", async () => {
    const { projectId } = makeRealtimeTestProject();
    const room = "feed:1";
    const history = { maxLength: 3, retentionSec: 60 };
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) {
      await publishToRoom(redis, {
        projectId,
        room,
        event: "post",
        data: { i },
        from: server,
        history,
        nowMs: t0 + i,
      });
    }

    const histKey = redis.keys.roomHistory(projectId, room);
    const entries = await redis.redis.xrange(histKey, "-", "+");
    expect(entries.map(([id]) => id)).toEqual(["3-0", "4-0", "5-0"]);
    expect(entries[0][1]).toEqual(
      expect.arrayContaining(["ev", '"post"', "d", '{"i":2}'])
    );

    // A publish 61s later expires everything older than the retention window.
    await publishToRoom(redis, {
      projectId,
      room,
      event: "post",
      data: { i: 5 },
      from: server,
      history,
      nowMs: t0 + 61_000,
    });
    expect(
      (await redis.redis.xrange(histKey, "-", "+")).map(([id]) => id)
    ).toEqual(["6-0"]);
    expect(
      await redis.redis.zrange(redis.keys.roomHistoryTimes(projectId, room), 0, -1)
    ).toEqual(["6"]);
  });

  it("starts a new epoch and drops old history when room state is lost", async () => {
    const { projectId } = makeRealtimeTestProject();
    const room = "feed:1";
    const history = { maxLength: 10, retentionSec: 60 };
    const first = await publishToRoom(redis, {
      projectId,
      room,
      event: "e",
      data: 1,
      from: server,
      history,
    });
    await redis.redis.del(redis.keys.roomMeta(projectId, room));
    const second = await publishToRoom(redis, {
      projectId,
      room,
      event: "e",
      data: 2,
      from: server,
      history,
    });
    expect(second).toMatchObject({ seq: "1" });
    expect("epoch" in second && "epoch" in first && second.epoch).not.toBe(
      "epoch" in first && first.epoch
    );
    expect(
      (await redis.redis.xrange(redis.keys.roomHistory(projectId, room), "-", "+")).length
    ).toBe(1);
  });

  it("validates key types before mutating", async () => {
    const { projectId } = makeRealtimeTestProject();
    await redis.redis.set(redis.keys.roomHistory(projectId, "r"), "oops");
    await expect(
      publishToRoom(redis, {
        projectId,
        room: "r",
        event: "e",
        data: 1,
        from: server,
      })
    ).rejects.toThrow("wrong type: history");
    expect(await redis.redis.exists(redis.keys.roomMeta(projectId, "r"))).toBe(0);
  });

  it("keeps projects separate and reports uncertain results", async () => {
    const a = makeRealtimeTestProject();
    const b = makeRealtimeTestProject();
    await publishToRoom(redis, { projectId: a.projectId, room: "x", event: "e", data: 1, from: server });
    const rb = await publishToRoom(redis, { projectId: b.projectId, room: "x", event: "e", data: 1, from: server });
    expect(rb).toMatchObject({ seq: "1" });
    expect(redis.keys.parseRoomChannel(redis.keys.roomChannel(a.projectId, "x:y"))).toEqual({
      projectId: a.projectId,
      room: "x:y",
    });

    const broken = await makeRealtimeTestRedis("realtime-test-broken");
    broken.redis.disconnect();
    await expect(
      publishToRoom(broken, { projectId: a.projectId, room: "x", event: "e", data: 1, from: server })
    ).rejects.toBeInstanceOf(RealtimePublishUncertainError);
  });
});
