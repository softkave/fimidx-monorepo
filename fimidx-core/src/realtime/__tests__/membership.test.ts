import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { makeRealtimeTestRedis } from "../../vitest/realtime.js";
import {
  getRealtimeRoomConnectionCount,
  listRealtimeActiveRooms,
  RealtimeMembershipRegistry,
} from "../membership.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("realtime membership registry", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis.close();
  });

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

  const count = (projectId: string, room: string) =>
    getRealtimeRoomConnectionCount(redis, projectId, room);

  it("counts connections per room across nodes, idempotently", async () => {
    const projectId = `p_${uuidv7()}`;
    const [a, b] = await Promise.all([node(), node()]);
    const m = (connectionId: string, room = "doc:1") => ({
      projectId,
      room,
      connectionId,
    });

    expect(await a.join(m("c1"))).toBe(1);
    expect(await b.join(m("c2"))).toBe(2);
    expect(await a.join(m("c1"))).toBe(-1);
    expect(await a.join(m("c1", "doc:2"))).toBe(1);
    expect(await count(projectId, "doc:1")).toBe(2);

    expect(await b.leave(m("c2"))).toBe(1);
    expect(await b.leave(m("c2"))).toBe(-1);
    expect(await a.leave(m("c1"))).toBe(0);
    expect(await count(projectId, "doc:1")).toBe(0);
    expect((await listRealtimeActiveRooms(redis, { projectId })).rooms).toEqual(
      [{ room: "doc:2", connections: 1 }],
    );
  });

  it("cleans up a node only after its lease expires", async () => {
    const projectId = `p_${uuidv7()}`;
    const survivor = await node();
    const crashed = await node(300);
    await survivor.join({ projectId, room: "doc:1", connectionId: "s1" });
    await crashed.join({ projectId, room: "doc:1", connectionId: "x1" });
    await crashed.join({ projectId, room: "doc:2", connectionId: "x1" });

    expect(await survivor.cleanupDeadNodes()).toMatchObject({ members: 0 });
    expect(await count(projectId, "doc:1")).toBe(2);

    await sleep(400);
    const result = await survivor.cleanupDeadNodes();
    expect(result.members).toBe(2);
    expect(await count(projectId, "doc:1")).toBe(1);
    expect(await count(projectId, "doc:2")).toBe(0);
    expect(
      await redis.redis.sismember(redis.keys.nodes(), crashed.nodeId),
    ).toBe(0);
    // Running it again is harmless.
    expect((await survivor.cleanupDeadNodes()).members).toBe(0);
  });

  it("restores records after a node outlives its lease", async () => {
    const projectId = `p_${uuidv7()}`;
    const other = await node();
    const slow = await node(200);
    const current = [
      { projectId, room: "doc:1", connectionId: "c1" },
      { projectId, room: "doc:1", connectionId: "c2" },
    ];
    for (const record of current) await slow.join(record);

    await sleep(300);
    await other.cleanupDeadNodes();
    expect(await count(projectId, "doc:1")).toBe(0);

    expect(await slow.renew()).toBe(false);
    expect(await slow.reconcile(current)).toEqual({ added: 2, removed: 0 });
    expect(await count(projectId, "doc:1")).toBe(2);
    expect(await slow.renew()).toBe(true);
  });

  it("reconciles records that changed while Redis writes failed", async () => {
    const projectId = `p_${uuidv7()}`;
    const a = await node();
    await a.join({ projectId, room: "doc:1", connectionId: "gone" });
    await a.join({ projectId, room: "doc:1", connectionId: "kept" });

    // "gone" left and "new" joined while writes were failing.
    const current = [
      { projectId, room: "doc:1", connectionId: "kept" },
      { projectId, room: "doc:3", connectionId: "new" },
    ];
    expect(await a.reconcile(current)).toEqual({ added: 1, removed: 1 });
    expect(await count(projectId, "doc:1")).toBe(1);
    expect(await count(projectId, "doc:3")).toBe(1);
    expect(await a.reconcile(current)).toEqual({ added: 0, removed: 0 });
  });

  it("releases everything on shutdown", async () => {
    const projectId = `p_${uuidv7()}`;
    const a = await node();
    await a.join({ projectId, room: "doc:1", connectionId: "c1" });
    await a.release();
    expect(await count(projectId, "doc:1")).toBe(0);
    expect(await redis.redis.exists(redis.keys.nodeLease(a.nodeId))).toBe(0);
  });

  it("pages and filters active rooms", async () => {
    const projectId = `p_${uuidv7()}`;
    const a = await node();
    for (let i = 0; i < 30; i++) {
      await a.join({ projectId, room: `doc:${i}`, connectionId: `c${i}` });
      await a.join({ projectId, room: `post:${i}`, connectionId: `c${i}` });
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listRealtimeActiveRooms(redis, {
        projectId,
        cursor,
        limit: 10,
        pattern: "post:*",
      });
      seen.push(...page.rooms.map((r) => r.room));
      cursor = page.cursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(30);
    expect(seen.every((room) => room.startsWith("post:"))).toBe(true);

    const other = await listRealtimeActiveRooms(redis, {
      projectId: `p_${uuidv7()}`,
    });
    expect(other).toEqual({ rooms: [], cursor: null });
  });
});
