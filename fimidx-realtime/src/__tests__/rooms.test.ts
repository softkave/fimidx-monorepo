import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishToRoom } from "fimidx-core/realtime/publish";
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

describe("realtime rooms across nodes", () => {
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let tenant: TestTenant;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([startTestNode(), startTestNode()]);
    tenant = await seedTenant({
      redis,
      rules: [
        { pattern: "doc:*", clientPublish: true, publishRatePerSec: 1_000, maxPayloadBytes: 1024 },
        { pattern: "readonly:*" },
      ],
    });
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  const allGrants = [
    { room: "doc:*", ops: ["subscribe" as const, "publish" as const] },
    { room: "readonly:*", ops: ["subscribe" as const, "publish" as const] },
  ];

  async function client(node: TestNode) {
    const { client } = await connectAuthed(
      node.url,
      tenant.token({ grants: allGrants })
    );
    return client;
  }

  function messages(c: TestClient, room: string) {
    return c.frames.filter(
      (f): f is Extract<typeof f, { op: "message" }> => f.op === "message" && f.room === room
    );
  }

  it("fans out in order across nodes and sends cursors to the sender", async () => {
    const room = "doc:order";
    const sender = await client(a);
    const sameNode = await client(a);
    const otherNode = await client(b);
    const joins = await Promise.all([sender, sameNode, otherNode].map((c) => join(c, room)));
    expect(new Set(joins.map((j) => j.epoch)).size).toBe(1);

    const count = 50;
    for (let i = 0; i < count; i++) {
      sender.send({ op: "publish", id: `p${i}`, room, event: "tick", data: { i } });
    }

    for (const receiver of [sameNode, otherNode]) {
      await expect.poll(() => messages(receiver, room).length).toBe(count);
      const received = messages(receiver, room);
      expect(received.map((m) => Number(m.seq))).toEqual(
        Array.from({ length: count }, (_, i) => Number(joins[0].seq) + i + 1)
      );
      expect(received.map((m) => (m.data as { i: number }).i)).toEqual(
        Array.from({ length: count }, (_, i) => i)
      );
      expect(received[0].from).toMatchObject({ sub: expect.any(String), connectionId: expect.any(String) });
    }

    // Sender gets acks plus payload-free cursors, never its own payloads.
    await expect
      .poll(() => sender.frames.filter((f) => f.op === "cursor").length)
      .toBe(count);
    expect(messages(sender, room)).toHaveLength(0);
    expect(sender.frames.filter((f) => f.op === "ack")).toHaveLength(count);

    for (const c of [sender, sameNode, otherNode]) c.close();
  });

  it("echoes to the sender when asked and keeps ephemeral events unsequenced", async () => {
    const room = "doc:echo";
    const sender = await client(a);
    const other = await client(b);
    await join(sender, room);
    await join(other, room);

    sender.send({ op: "publish", id: "e1", room, event: "note", data: 1, echo: true });
    await sender.waitFor("message", (m) => m.event === "note");

    sender.send({ op: "publish", id: "e2", room, event: "cursor.move", data: { x: 1 }, ephemeral: true });
    const ack = await sender.waitFor("ack", (f) => f.id === "e2");
    expect(ack.seq).toBeUndefined();
    const moved = await other.waitFor("message", (m) => m.event === "cursor.move");
    expect(moved.seq).toBeUndefined();
    await new Promise((r) => setTimeout(r, 100));
    expect(messages(sender, room).filter((m) => m.event === "cursor.move")).toHaveLength(0);
    sender.close();
    other.close();
  });

  it("delivers server publishes to every node", async () => {
    const room = "doc:server";
    const x = await client(a);
    const y = await client(b);
    const [jx] = await Promise.all([join(x, room), join(y, room)]);
    await publishToRoom(redis, {
      projectId: tenant.project.projectId,
      room,
      event: "server.notice",
      data: { ok: true },
      from: { server: true },
    });
    for (const c of [x, y]) {
      const m = await c.waitFor("message", (f) => f.event === "server.notice");
      expect(m).toMatchObject({ seq: String(Number(jx.seq) + 1), from: { server: true } });
    }

    x.close();
    y.close();
  });

  it("stops delivery after leave and unsubscribes empty rooms", async () => {
    const room = "doc:leave";
    const stay = await client(b);
    const go = await client(a);
    await join(stay, room);
    await join(go, room);
    expect(a.node.stats().localRooms).toBeGreaterThan(0);
    const before = a.node.stats().localRooms;

    go.send({ op: "leave", id: "l1", room });
    await go.waitFor("left", (f) => f.id === "l1");
    expect(a.node.stats().localRooms).toBe(before - 1);

    await publishToRoom(redis, {
      projectId: tenant.project.projectId,
      room,
      event: "after",
      data: 1,
      from: { server: true },
    });
    await stay.waitFor("message", (m) => m.event === "after");
    await new Promise((r) => setTimeout(r, 100));
    expect(messages(go, room)).toHaveLength(0);
    stay.close();
    go.close();
  });

  it("denies rooms without both a rule and a grant", async () => {
    const limited = (
      await connectAuthed(a.url, tenant.token({ grants: [{ room: "doc:mine", ops: ["subscribe"] }] }))
    ).client;
    limited.send({ op: "join", id: "j1", room: "doc:other" });
    expect(await limited.waitFor("error", (f) => f.id === "j1")).toMatchObject({
      code: "forbidden",
      room: "doc:other",
      retryable: false,
    });

    const full = await client(a);
    full.send({ op: "join", id: "j2", room: "chat:1" });
    expect(await full.waitFor("error", (f) => f.id === "j2")).toMatchObject({ code: "forbidden" });

    full.send({ op: "join", id: "j3", room: "doc:*" });
    expect(await full.waitFor("error", (f) => f.id === "j3")).toMatchObject({ code: "invalid_frame" });

    // Subscribe-only grant can't publish even when joined.
    await join(limited, "doc:mine");
    limited.send({ op: "publish", id: "p1", room: "doc:mine", event: "x", data: 1 });
    expect(await limited.waitFor("error", (f) => f.id === "p1")).toMatchObject({ code: "forbidden" });

    limited.close();
    full.close();
  });

  it("validates publishes against the rule", async () => {
    const c = await client(a);
    c.send({ op: "publish", id: "p1", room: "doc:v", event: "x", data: 1 });
    expect(await c.waitFor("error", (f) => f.id === "p1")).toMatchObject({ code: "not_joined" });

    await join(c, "doc:v");
    await join(c, "readonly:v");
    c.send({ op: "publish", id: "p2", room: "readonly:v", event: "x", data: 1 });
    expect(await c.waitFor("error", (f) => f.id === "p2")).toMatchObject({ code: "forbidden" });

    c.send({ op: "publish", id: "p3", room: "doc:v", event: "x", data: "y".repeat(2000) });
    expect(await c.waitFor("error", (f) => f.id === "p3")).toMatchObject({ code: "payload_too_large" });

    c.send({ op: "publish", id: "p4", room: "doc:v", event: "server.fake", data: 1 });
    expect(await c.waitFor("error", (f) => f.id === "p4")).toMatchObject({ code: "invalid_frame" });

    // Retrying a publish ID returns the original seq; changing it conflicts.
    c.send({ op: "publish", id: "p5", room: "doc:v", event: "x", data: 1 });
    const first = await c.waitFor("ack", (f) => f.id === "p5");
    c.send({ op: "publish", id: "p5", room: "doc:v", event: "x", data: 1 });
    expect(await c.waitFor("ack", (f) => f.id === "p5")).toEqual(first);
    c.send({ op: "publish", id: "p5", room: "doc:v", event: "x", data: 2 });
    expect(await c.waitFor("error", (f) => f.id === "p5")).toMatchObject({ code: "publish_conflict" });
    c.close();
  });

  it("doesn't drop or duplicate messages published during a join", async () => {
    const room = "doc:race";
    const publishing = (async () => {
      for (let i = 0; i < 100; i++) {
        await publishToRoom(redis, {
          projectId: tenant.project.projectId,
          room,
          event: "tick",
          data: i,
          from: { server: true },
        });
      }
    })();
    await new Promise((r) => setTimeout(r, 5));
    const c = await client(b);
    const joined = await join(c, room);
    await publishing;
    const start = Number(joined.seq);
    await expect
      .poll(() => messages(c, room).length, { timeout: 5_000 })
      .toBe(100 - start);
    expect(messages(c, room).map((m) => Number(m.seq))).toEqual(
      Array.from({ length: 100 - start }, (_, i) => start + i + 1)
    );
    c.close();
  });

  it("delivers to a node running in a separate process", async () => {
    const remote = await spawnRealtimeNode();
    try {
      const room = "doc:process";
      const local = await client(a);
      const far = (
        await connectAuthed(remote.url, tenant.token({ grants: allGrants }))
      ).client;
      await join(local, room);
      await join(far, room);
      for (let i = 0; i < 20; i++) {
        local.send({ op: "publish", id: `x${i}`, room, event: "tick", data: i });
      }

      await expect.poll(() => messages(far, room).length).toBe(20);
      expect(messages(far, room).map((m) => m.data)).toEqual(
        Array.from({ length: 20 }, (_, i) => i)
      );
      local.close();
      far.close();
    } finally {
      expect(await remote.stop()).toBe(0);
    }
  });
});
