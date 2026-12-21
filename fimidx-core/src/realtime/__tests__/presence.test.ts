import type { Redis } from "ioredis";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeLimits } from "../../definitions/realtime.js";
import { realtimeServerFrameSchema } from "../../definitions/realtimeProtocol.js";
import { makeRealtimeTestRedis } from "../../vitest/realtime.js";
import { decodeRoomEnvelope } from "../publish.js";
import { RealtimeMembershipRegistry } from "../membership.js";
import {
  presenceDiffFromEnvelope,
  readRealtimePresence,
  removeRealtimePresence,
  setRealtimePresence,
  type RealtimePresenceDiff,
} from "../presence.js";

describe("realtime presence", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let subscriber: Redis;
  const diffs = new Map<string, RealtimePresenceDiff[]>();

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    subscriber = redis.redis.duplicate();
    subscriber.on("message", (channel, message) => {
      const envelope = decodeRoomEnvelope(message);
      const diff = envelope && presenceDiffFromEnvelope(envelope);
      if (!diff) return;
      const list = diffs.get(channel) ?? [];
      list.push(diff);
      diffs.set(channel, list);
    });
  });

  afterAll(async () => {
    subscriber.disconnect();
    await redis.close();
  });

  async function room() {
    const projectId = `p_${uuidv7()}`;
    const name = "doc:1";
    const channel = redis.keys.roomChannel(projectId, name);
    await subscriber.subscribe(channel);
    return {
      projectId,
      room: name,
      diffs: () => diffs.get(channel) ?? [],
    };
  }

  async function node(leaseMs = 10_000) {
    const registry = new RealtimeMembershipRegistry(
      redis.redis,
      redis.keys,
      `n_${uuidv7()}`,
      leaseMs,
    );
    await registry.register();
    return registry;
  }

  const read = (r: { projectId: string; room: string }) =>
    readRealtimePresence(redis, r.projectId, r.room);

  it("groups a user's tabs and orders diffs", async () => {
    const r = await room();
    const base = { projectId: r.projectId, room: r.room };
    const info = { name: "Alice", color: "#f00" };

    await setRealtimePresence(redis, {
      ...base,
      connectionId: "c1",
      sub: "alice",
      info,
    });
    await setRealtimePresence(redis, {
      ...base,
      connectionId: "c2",
      sub: "alice",
      info,
      state: { cursor: [1, 2] },
    });
    await setRealtimePresence(redis, {
      ...base,
      connectionId: "c3",
      sub: "bob",
    });

    expect(await read(r)).toEqual([
      {
        sub: "alice",
        connectionIds: ["c1", "c2"],
        info,
        state: { cursor: [1, 2] },
      },
      { sub: "bob", connectionIds: ["c3"] },
    ]);

    await expect.poll(() => r.diffs().length).toBe(3);
    const [first, second, third] = r.diffs();
    expect(first.joins).toMatchObject([
      { sub: "alice", connectionIds: ["c1"] },
    ]);
    expect(first.updates).toEqual([]);
    // A second tab is an update to the same member, not a new join.
    expect(second.joins).toEqual([]);
    expect(second.updates).toMatchObject([
      { sub: "alice", connectionIds: ["c1", "c2"], state: { cursor: [1, 2] } },
    ]);
    expect(third.joins).toMatchObject([{ sub: "bob" }]);

    for (const diff of r.diffs()) {
      expect(
        realtimeServerFrameSchema.safeParse({
          op: "presence.diff",
          room: r.room,
          ...diff,
        }).success,
      ).toBe(true);
    }
  });

  it("uses the most recent state across a user's tabs", async () => {
    const r = await room();
    const base = { projectId: r.projectId, room: r.room, sub: "alice" };
    await setRealtimePresence(
      redis,
      { ...base, connectionId: "c1", state: { v: "old" } },
      1_000,
    );
    await setRealtimePresence(
      redis,
      { ...base, connectionId: "c2", state: { v: "new" } },
      2_000,
    );
    await setRealtimePresence(
      redis,
      { ...base, connectionId: "c1", state: { v: "old" } },
      1_500,
    );
    expect((await read(r))[0].state).toEqual({ v: "new" });
  });

  it("publishes leaves and updates the remaining member", async () => {
    const r = await room();
    const base = { projectId: r.projectId, room: r.room, sub: "alice" };
    await setRealtimePresence(redis, { ...base, connectionId: "c1" });
    await setRealtimePresence(redis, { ...base, connectionId: "c2" });

    await removeRealtimePresence(redis, { ...base, connectionId: "c1" });
    await removeRealtimePresence(redis, { ...base, connectionId: "c2" });
    // Removing again is a no-op and publishes nothing.
    await removeRealtimePresence(redis, { ...base, connectionId: "c2" });

    await expect.poll(() => r.diffs().length).toBe(4);
    const [, , afterFirst, afterSecond] = r.diffs();
    expect(afterFirst.leaves).toEqual([{ sub: "alice", connectionId: "c1" }]);
    expect(afterFirst.updates).toMatchObject([
      { sub: "alice", connectionIds: ["c2"] },
    ]);
    expect(afterSecond.leaves).toEqual([{ sub: "alice", connectionId: "c2" }]);
    expect(afterSecond.updates).toEqual([]);
    expect(await read(r)).toEqual([]);
  });

  it("removes presence when a membership ends", async () => {
    const r = await room();
    const registry = await node();
    const record = { projectId: r.projectId, room: r.room, connectionId: "c1" };
    await registry.join(record);
    await setRealtimePresence(redis, { ...record, sub: "alice" });
    expect(await read(r)).toHaveLength(1);

    await registry.leave(record);
    expect(await read(r)).toEqual([]);
    await expect.poll(() => r.diffs().length).toBe(2);
    expect(r.diffs()[1].leaves).toEqual([{ sub: "alice", connectionId: "c1" }]);
  });

  it("clears a crashed node's presence once its lease expires, and only its own", async () => {
    const r = await room();
    const survivor = await node();
    const crashed = await node(300);
    const alive = {
      projectId: r.projectId,
      room: r.room,
      connectionId: "alive",
    };
    const dead1 = {
      projectId: r.projectId,
      room: r.room,
      connectionId: "dead1",
    };
    const dead2 = {
      projectId: r.projectId,
      room: r.room,
      connectionId: "dead2",
    };
    for (const [registry, record, sub] of [
      [survivor, alive, "alice"],
      [crashed, dead1, "alice"],
      [crashed, dead2, "bob"],
    ] as const) {
      await registry.join(record);
      await setRealtimePresence(redis, { ...record, sub });
    }

    // Leases are still valid, so nothing is removed yet.
    await survivor.cleanupDeadNodes();
    expect(await read(r)).toHaveLength(2);

    await new Promise((resolve) => setTimeout(resolve, 450));
    expect((await survivor.cleanupDeadNodes()).members).toBe(2);
    expect(await read(r)).toEqual([{ sub: "alice", connectionIds: ["alive"] }]);

    const leaves = r
      .diffs()
      .flatMap((diff) => diff.leaves)
      .map((leave) => leave.connectionId)
      .sort();
    expect(leaves).toEqual(["dead1", "dead2"]);
    // A second pass finds nothing.
    expect((await survivor.cleanupDeadNodes()).members).toBe(0);
  });

  it("rejects oversized state", async () => {
    const r = await room();
    await expect(
      setRealtimePresence(redis, {
        projectId: r.projectId,
        room: r.room,
        connectionId: "c1",
        sub: "alice",
        state: { blob: "x".repeat(kRealtimeLimits.maxPresenceStateBytes) },
      }),
    ).rejects.toThrow(RangeError);
    expect(await read(r)).toEqual([]);
  });
});
