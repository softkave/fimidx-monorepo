import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeClient, type RealtimeClient } from "fimidx/realtime";
import { deleteRealtimeSubjectEvents } from "fimidx-core/realtime/history";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { publishRealtimeControl } from "fimidx-core/serverHelpers/realtime/realtimeRedis";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  connectAuthed,
  seedTenant,
  startTestNode,
  type TestClient,
  type TestNode,
  type TestTenant,
} from "./helpers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await sleep(10);
  }
}

describe("realtime resume", () => {
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let tenant: TestTenant;
  const sdkClients: RealtimeClient[] = [];
  const nodes: TestNode[] = [];

  const history = { maxLength: 50, retentionSec: 3_600 };
  const bigHistory = { maxLength: 5_000, retentionSec: 3_600 };
  const grants = [
    { room: "*:*", ops: ["subscribe" as const, "history" as const] },
  ];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([startTestNode(), startTestNode()]);
    tenant = await seedTenant({
      redis,
      rules: [
        { pattern: "doc:*", clientPublish: true, history },
        { pattern: "big:*", clientPublish: true, history: bigHistory },
        { pattern: "plain:*" },
      ],
    });
  });

  afterEach(async () => {
    for (const client of sdkClients.splice(0)) client.close();
    await Promise.all(nodes.splice(0).map((node) => node.close().catch(() => {})));
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  const projectId = () => tenant.project.projectId;

  function serverPublish(room: string, i: number, rules = history) {
    return publishToRoom(redis, {
      projectId: projectId(),
      room,
      event: "note",
      data: { i },
      from: { server: true },
      history: rules,
    });
  }

  function user(node: { url: string }, sub = "reader", ops = grants) {
    return connectAuthed(node.url, tenant.token({ sub, grants: ops })).then((r) => r.client);
  }

  /** Joins fresh to learn the room's epoch and position. */
  async function position(room: string, node = a) {
    const probe = await user(node, "probe");
    probe.send({ op: "join", id: "j", room });
    const joined = await probe.waitFor("joined", (f) => f.id === "j");
    probe.close();
    return { epoch: joined.epoch, seq: joined.seq };
  }

  async function resume(
    client: TestClient,
    room: string,
    from: { epoch: string; seq: string },
  ) {
    client.send({ op: "join", id: "r", room, resumeFrom: from });
    return client.waitFor("joined", (f) => f.id === "r");
  }

  const seqs = (c: TestClient) =>
    c.frames.flatMap((f) => (f.op === "message" && f.seq ? [Number(f.seq)] : []));
  const resyncs = (c: TestClient) =>
    c.frames.flatMap((f) => (f.op === "resync_required" ? [f.reason] : []));

  it("replays missed events in order before live ones, across nodes", async () => {
    const room = "doc:replay";
    await serverPublish(room, 1);
    await serverPublish(room, 2);
    const from = await position(room);
    expect(from.seq).toBe("2");

    for (let i = 3; i <= 6; i++) await serverPublish(room, i);
    const reader = await user(b);
    const joined = await resume(reader, room, { epoch: from.epoch, seq: "2" });
    expect(joined).toMatchObject({ resumed: true, seq: "6" });
    await until(() => seqs(reader).length === 4);
    expect(seqs(reader)).toEqual([3, 4, 5, 6]);
    const replayed = reader.frames.find((f) => f.op === "message" && f.seq === "4");
    expect(replayed).toMatchObject({
      event: "note",
      data: { i: 4 },
      from: { server: true },
    });

    // Live traffic continues from there without repeats.
    await serverPublish(room, 7);
    await until(() => seqs(reader).length === 5);
    expect(seqs(reader)).toEqual([3, 4, 5, 6, 7]);
    expect(resyncs(reader)).toEqual([]);
    reader.close();
  });

  it("resumes with nothing missing", async () => {
    const room = "doc:caught-up";
    await serverPublish(room, 1);
    const from = await position(room);
    const reader = await user(a);
    const joined = await resume(reader, room, from);
    expect(joined).toMatchObject({ resumed: true, seq: "1" });
    await sleep(100);
    expect(seqs(reader)).toEqual([]);
    expect(resyncs(reader)).toEqual([]);
    reader.close();
  });

  it("delivers every event exactly once while traffic is live during replay", async () => {
    const room = "big:live";
    await serverPublish(room, 1, bigHistory);
    const from = await position(room);
    const total = 400;

    let publishing = true;
    const publisher = (async () => {
      for (let i = 2; i <= total; i++) {
        await serverPublish(room, i, bigHistory);
        if (i % 7 === 0) await sleep(1);
      }
      publishing = false;
    })();

    const reader = await user(b);
    const joined = await resume(reader, room, from);
    expect(joined.resumed).toBe(true);
    await publisher;
    expect(publishing).toBe(false);
    await until(() => seqs(reader).length >= total - 1);
    await sleep(100);
    expect(seqs(reader)).toEqual(Array.from({ length: total - 1 }, (_, i) => i + 2));
    expect(resyncs(reader)).toEqual([]);
    reader.close();
  });

  it("falls back to a snapshot resync when replay isn't possible", async () => {
    // Different epoch, and a cursor ahead of the room.
    const room = "doc:fallback";
    await serverPublish(room, 1);
    const from = await position(room);
    let expectedSeq = 1;
    for (const [label, cursor] of [
      ["epoch", { epoch: "other-epoch", seq: "1" }],
      ["ahead", { epoch: from.epoch, seq: "99999" }],
    ] as const) {
      const c = await user(a);
      const joined = await resume(c, room, cursor);
      expect(joined.resumed).toBeUndefined();
      expect(joined.seq).toBe(String(expectedSeq));
      const resync = await c.waitFor("resync_required");
      expect(resync).toMatchObject({ room, reason: label });
      // The membership still works for newer events.
      await serverPublish(room, ++expectedSeq);
      await c.waitFor("message");
      c.close();
    }
  });

  it("needs history on the rule and the token", async () => {
    const plainFrom = await position("plain:room");
    const c1 = await user(a);
    await resume(c1, "plain:room", plainFrom);
    expect(await c1.waitFor("resync_required")).toMatchObject({
      reason: "history_unavailable",
    });

    const room = "doc:no-grant";
    await serverPublish(room, 1);
    await serverPublish(room, 2);
    const from = await position(room);
    await serverPublish(room, 3);
    const c2 = await user(a, "no-history", [{ room: "doc:*", ops: ["subscribe"] }]);
    const joined = await resume(c2, room, { epoch: from.epoch, seq: "2" });
    expect(joined.resumed).toBeUndefined();
    expect(await c2.waitFor("resync_required")).toMatchObject({
      reason: "history_unavailable",
    });
    expect(seqs(c2)).toEqual([]);
    c1.close();
    c2.close();
  });

  it("resyncs when an event in the missed range was deleted or trimmed", async () => {
    const room = "doc:gap";
    const publishAs = (sub: string, i: number) =>
      publishToRoom(redis, {
        projectId: projectId(),
        room,
        event: "note",
        data: { i },
        from: { sub, connectionId: `c_${sub}` },
        history,
      });
    await publishAs("bob", 1);
    const from = await position(room);
    await publishAs("alice", 2);
    await publishAs("bob", 3);
    await deleteRealtimeSubjectEvents(redis, { projectId: projectId(), sub: "alice" });

    const deleted = await user(a);
    await resume(deleted, room, { epoch: from.epoch, seq: "1" });
    expect(await deleted.waitFor("resync_required")).toMatchObject({ reason: "gap" });
    expect(seqs(deleted)).toEqual([]);

    // The room keeps 50 events, so a cursor older than that has been trimmed.
    const trimmedRoom = "doc:trimmed";
    await serverPublish(trimmedRoom, 1);
    const trimmedFrom = await position(trimmedRoom);
    for (let i = 2; i <= 60; i++) await serverPublish(trimmedRoom, i);
    const trimmed = await user(a);
    await resume(trimmed, trimmedRoom, trimmedFrom);
    expect(await trimmed.waitFor("resync_required")).toMatchObject({ reason: "gap" });
    deleted.close();
    trimmed.close();
  });

  it("resyncs instead of replaying more than the replay cap", async () => {
    const room = "big:far";
    await serverPublish(room, 0, bigHistory);
    const from = await position(room);
    for (let i = 1; i <= 1_100; i++) await serverPublish(room, i, bigHistory);
    const c = await user(b);
    const joined = await resume(c, room, from);
    expect(joined).toMatchObject({ seq: "1101" });
    expect(joined.resumed).toBeUndefined();
    expect(await c.waitFor("resync_required")).toMatchObject({ reason: "too_large" });
    expect(seqs(c)).toEqual([]);
    c.close();
  }, 30_000);

  it("asks a member to resync when live traffic overflows the join buffer", async () => {
    const tiny = await startTestNode({ joinBufferEnvelopes: 0 });
    nodes.push(tiny);
    const room = "big:overflow";
    await serverPublish(room, 0, bigHistory);

    let running = true;
    const publisher = (async () => {
      for (let i = 1; running; i++) {
        await serverPublish(room, i, bigHistory);
        await sleep(1);
      }
    })();

    let overflowed = false;
    for (let attempt = 0; attempt < 40 && !overflowed; attempt++) {
      const c = await user(tiny);
      c.send({ op: "join", id: "j", room });
      await c.waitFor("joined", (f) => f.id === "j");
      await sleep(30);
      overflowed = resyncs(c).includes("overflow");
      c.close();
    }

    running = false;
    await publisher;
    expect(overflowed).toBe(true);
  }, 30_000);

  it("keeps a reconnecting SDK client gapless without a resync", async () => {
    const room = "doc:sdk";
    await serverPublish(room, 1);

    const client = createRealtimeClient({
      url: a.url,
      getToken: () => tenant.token({ sub: "sdk", grants }),
      reconnect: { initialDelayMs: 300, maxDelayMs: 300, jitter: 0 } as never,
    });
    sdkClients.push(client);
    const sdkRoom = client.room(room);
    const received: number[] = [];
    const resyncReasons: string[] = [];
    sdkRoom.onMessage((m) => {
      if (m.seq) received.push(Number(m.seq));
    });
    sdkRoom.onResync((e) => resyncReasons.push(e.reason));
    await new Promise<void>((resolve) => sdkRoom.onJoined(() => resolve()));

    await serverPublish(room, 2);
    await until(() => received.length === 1);

    const before = client.connectionId;
    await publishRealtimeControl(redis, {
      type: "kick",
      projectId: projectId(),
      connectionId: before,
      code: 1012,
      reason: "restart",
    });
    // These land while the client is disconnected.
    for (let i = 3; i <= 6; i++) await serverPublish(room, i);
    await until(() => client.status === "open" && client.connectionId !== before);
    await serverPublish(room, 7);
    await until(() => received.length === 6);

    expect(received).toEqual([2, 3, 4, 5, 6, 7]);
    expect(resyncReasons).toEqual([]);
  });
});
