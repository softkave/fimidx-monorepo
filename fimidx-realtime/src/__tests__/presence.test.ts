import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeLimits } from "fimidx-core/definitions/realtime";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  connectAuthed,
  join,
  seedTenant,
  startTestNode,
  type TestClient,
  type TestNode,
  type TestTenant,
} from "./helpers.js";
import { spawnRealtimeNode } from "./spawnNode.js";

describe("realtime presence on two nodes", () => {
  const leaseMs = 1_500;
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let tenant: TestTenant;

  const withPresence = [
    { room: "doc:*", ops: ["subscribe" as const, "presence" as const] },
  ];
  const subscribeOnly = [{ room: "doc:*", ops: ["subscribe" as const] }];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([
      startTestNode({ connectionLeaseMs: leaseMs }),
      startTestNode({ connectionLeaseMs: leaseMs }),
    ]);
    tenant = await seedTenant({
      redis,
      rules: [
        { pattern: "doc:*", presence: true, clientPublish: true },
        { pattern: "quiet:*" },
        { pattern: "huge:*", presence: true, broadcastOnly: true },
      ],
    });
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  function user(
    node: { url: string },
    sub: string,
    options: { grants?: typeof withPresence; info?: { name: string } } = {},
  ) {
    return connectAuthed(
      node.url,
      tenant.token({
        sub,
        grants: options.grants ?? withPresence,
        ...(options.info ? { info: options.info } : {}),
      }),
    ).then((r) => r.client);
  }

  const diffs = (c: TestClient) =>
    c.frames.filter(
      (f): f is Extract<typeof f, { op: "presence.diff" }> =>
        f.op === "presence.diff",
    );

  it("shares members, state and leaves between nodes", async () => {
    const room = "doc:team";
    const alice = await user(a, "alice", { info: { name: "Alice" } });
    const aliceJoined = await join(alice, room);
    expect(aliceJoined.presence).toMatchObject([
      { sub: "alice", info: { name: "Alice" } },
    ]);

    const bob = await user(b, "bob", { info: { name: "Bob" } });
    const bobJoined = await join(bob, room);
    expect(bobJoined.presence?.map((m) => m.sub)).toEqual(["alice", "bob"]);

    const joinDiff = await alice.waitFor("presence.diff", (f) =>
      f.joins.some((m) => m.sub === "bob"),
    );
    expect(joinDiff.room).toBe(room);
    expect(joinDiff.joins[0].info).toEqual({ name: "Bob" });

    bob.send({ op: "presence.set", id: "p1", room, state: { typing: true } });
    expect((await bob.waitForReply("p1")).op).toBe("ack");
    const update = await alice.waitFor("presence.diff", (f) =>
      f.updates.some((m) => m.sub === "bob" && m.state?.typing === true),
    );
    expect(update.joins).toEqual([]);

    // A second tab for bob is an update to the same member.
    const bob2 = await user(a, "bob");
    await join(bob2, room);
    const twoTabs = await alice.waitFor("presence.diff", (f) =>
      f.updates.some((m) => m.sub === "bob" && m.connectionIds.length === 2),
    );
    expect(twoTabs.joins).toEqual([]);

    bob2.close();
    const bob2Left = await alice.waitFor(
      "presence.diff",
      (f) => f.leaves.length > 0,
    );
    expect(bob2Left.updates).toMatchObject([{ sub: "bob" }]);
    expect(bob2Left.updates[0].connectionIds).toHaveLength(1);

    bob.close();
    const bobLeft = await alice.waitFor(
      "presence.diff",
      (f) => f.leaves.some((l) => l.sub === "bob") && f.updates.length === 0,
    );
    expect(bobLeft.joins).toEqual([]);
    alice.close();
  });

  it("takes identity from the token, not the client", async () => {
    const room = "doc:identity";
    const watcher = await user(a, "watcher");
    await join(watcher, room);
    const mallory = await user(b, "mallory", { info: { name: "Mallory" } });
    await join(mallory, room);
    mallory.send({
      op: "presence.set",
      room,
      state: { sub: "admin", info: { name: "Admin" } },
    });

    const update = await watcher.waitFor("presence.diff", (f) =>
      f.updates.some((m) => m.sub === "mallory"),
    );
    expect(update.updates[0].info).toEqual({ name: "Mallory" });
    expect(update.updates.some((m) => m.sub === "admin")).toBe(false);
    watcher.close();
    mallory.close();
  });

  it("needs both the rule and the grant", async () => {
    const room = "doc:private";
    const visible = await user(a, "visible");
    await join(visible, room);

    // A subscriber without the presence grant sees and announces nothing.
    const lurker = await user(b, "lurker", { grants: subscribeOnly });
    const lurkerJoined = await join(lurker, room);
    expect(lurkerJoined.presence).toBeUndefined();
    lurker.send({ op: "presence.set", id: "s1", room, state: { x: 1 } });
    const denied = await lurker.waitForReply("s1");
    expect(denied).toMatchObject({ op: "error", code: "forbidden" });
    visible.send({ op: "presence.set", id: "v1", room, state: { here: true } });
    await visible.waitForReply("v1");
    await new Promise((r) => setTimeout(r, 200));
    expect(diffs(lurker)).toEqual([]);
    expect(
      diffs(visible).some((d) => d.joins.some((m) => m.sub === "lurker")),
    ).toBe(false);

    // Rule without presence, and broadcast-only rooms.
    for (const quietRoom of ["quiet:1", "huge:1"]) {
      const c = await user(a, "someone", {
        grants: [{ room: "*:*", ops: ["subscribe", "presence"] }],
      });
      const joined = await join(c, quietRoom);
      expect(joined.presence).toBeUndefined();
      c.send({ op: "presence.set", id: "q1", room: quietRoom, state: {} });
      expect(await c.waitForReply("q1")).toMatchObject({
        op: "error",
        code: "forbidden",
      });
      c.close();
    }

    visible.close();
    lurker.close();
  });

  it("bounds state size and update rate", async () => {
    const room = "doc:limits";
    const c = await user(a, "limited");
    await join(c, room);

    c.send({
      op: "presence.set",
      id: "big",
      room,
      state: { blob: "x".repeat(kRealtimeLimits.maxPresenceStateBytes) },
    });
    expect(await c.waitForReply("big")).toMatchObject({
      op: "error",
      code: "payload_too_large",
    });

    const total = kRealtimeLimits.presenceSetsPerSec * 4;
    for (let i = 0; i < total; i++) {
      c.send({ op: "presence.set", id: `r${i}`, room, state: { i } });
    }

    const replies = await Promise.all(
      Array.from({ length: total }, (_, i) => c.waitForReply(`r${i}`)),
    );
    const limited = replies.filter(
      (r) => r.op === "error" && r.code === "rate_limited",
    );
    expect(limited.length).toBeGreaterThan(0);
    expect(replies.some((r) => r.op === "ack")).toBe(true);
    c.close();
  });

  it("removes presence when a member leaves a room without closing", async () => {
    const room = "doc:leave";
    const watcher = await user(a, "watcher");
    await join(watcher, room);
    const mover = await user(b, "mover");
    await join(mover, room);
    await watcher.waitFor("presence.diff", (f) =>
      f.joins.some((m) => m.sub === "mover"),
    );

    mover.send({ op: "leave", id: "l1", room });
    await watcher.waitFor("presence.diff", (f) =>
      f.leaves.some((l) => l.sub === "mover"),
    );
    watcher.close();
    mover.close();
  });

  it("clears a crashed node's members after its lease expires", async () => {
    const room = "doc:crash";
    const watcher = await user(a, "watcher");
    await join(watcher, room);

    const crashing = await spawnRealtimeNode({
      REALTIME_CONNECTION_LEASE_MS: String(leaseMs),
    });
    const victim = await user(crashing, "victim");
    await join(victim, room);
    await watcher.waitFor("presence.diff", (f) =>
      f.joins.some((m) => m.sub === "victim"),
    );

    await crashing.stop("SIGKILL");
    const left = await watcher.waitFor(
      "presence.diff",
      (f) => f.leaves.some((l) => l.sub === "victim"),
      leaseMs * 5,
    );
    expect(left.leaves).toHaveLength(1);

    // A fresh joiner no longer sees the ghost.
    const late = await user(b, "late");
    const joined = await join(late, room);
    expect(joined.presence?.map((m) => m.sub).sort()).toEqual([
      "late",
      "watcher",
    ]);
    watcher.close();
    late.close();
  }, 30_000);
});
