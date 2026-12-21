import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createRealtimeClient,
  defineRealtimeEvents,
  RealtimeRequestError,
  type RealtimeClient,
  type RealtimeClientOptions,
  type RealtimeStatus,
} from "fimidx/realtime";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { publishRealtimeControl } from "fimidx-core/serverHelpers/realtime/realtimeRedis";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { connectAuthed, join, seedTenant, startTestNode, type TestNode, type TestTenant } from "./helpers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Records the outcome immediately so early rejections aren't unhandled. */
function outcome(promise: Promise<unknown>) {
  return promise.then(
    () => "ok",
    (error: RealtimeRequestError) => error.code
  );
}

async function until(check: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await sleep(10);
  }
}

const pageEvents = defineRealtimeEvents({
  "page.updated": {
    parse(data: unknown) {
      const revision = (data as { revision?: unknown } | null)?.revision;
      if (typeof revision !== "number") throw new Error("revision must be a number");
      return { revision };
    },
  },
});

describe("realtime client SDK", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let shared: TestNode;
  const clients: RealtimeClient[] = [];
  const nodes: TestNode[] = [];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    shared = await startTestNode();
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    await Promise.all(nodes.splice(0).map((node) => node.close().catch(() => {})));
  });

  afterAll(async () => {
    await shared?.close();
    await redis?.close();
  });

  function client(options: Partial<RealtimeClientOptions> & Pick<RealtimeClientOptions, "getToken">) {
    const created = createRealtimeClient({
      url: shared.url,
      reconnect: { initialDelayMs: 40, maxDelayMs: 200 },
      ...options,
    });
    clients.push(created);
    return created;
  }

  async function node(config: Parameters<typeof startTestNode>[0] = {}) {
    const started = await startTestNode(config);
    nodes.push(started);
    return started;
  }

  function tenant(): Promise<TestTenant> {
    return seedTenant({ redis, rules: [{ pattern: "doc:*", clientPublish: true }] });
  }

  function statuses(target: RealtimeClient) {
    const seen: RealtimeStatus[] = [];
    target.onStatus((status) => seen.push(status));
    return seen;
  }

  it("joins rooms and type-checks events in both directions", async () => {
    const t = await tenant();
    const errors: unknown[] = [];
    const reader = client({ getToken: () => t.token({ sub: "reader" }), onError: (e) => errors.push(e) });
    const writer = client({ getToken: () => t.token({ sub: "writer" }) });
    const readerRoom = reader.room("doc:typed", { events: pageEvents });
    const writerRoom = writer.room("doc:typed", { events: pageEvents });
    const received: number[] = [];
    readerRoom.on("page.updated", (data) => received.push(data.revision));
    await Promise.all([reader.whenOpen(), writer.whenOpen()]);
    await until(() => readerRoom.state === "joined" && writerRoom.state === "joined");

    const ack = await writerRoom.publish("page.updated", { revision: 1 });
    expect(ack.seq).toBe("1");
    await until(() => received.length === 1);
    expect(received).toEqual([1]);
    expect(readerRoom.cursor?.seq).toBe("1");

    // @ts-expect-error revision must be a number
    const invalid = writerRoom.publish("page.updated", { revision: "2" });
    await expect(invalid).rejects.toMatchObject({ code: "invalid_event" });

    // A backend sending a malformed payload is dropped, not delivered.
    await publishToRoom(redis, {
      projectId: t.project.projectId,
      room: "doc:typed",
      event: "page.updated",
      data: { revision: "bad" },
      from: { server: true },
    });
    await until(() => errors.length === 1);
    expect(errors[0]).toMatchObject({ code: "invalid_event" });
    expect(received).toEqual([1]);
  });

  it("reconnects after a drain, rejoins and asks the app to resync", async () => {
    const t = await tenant();
    const [a, b] = await Promise.all([node(), node()]);
    let target = a.url;
    const sub = client({ url: () => target, getToken: () => t.token() });
    const room = sub.room("doc:moving");
    const resyncs: string[] = [];
    room.onResync((event) => resyncs.push(event.reason));
    await sub.whenOpen();
    await until(() => room.state === "joined");
    const firstConnection = sub.connectionId;
    const seen = statuses(sub);

    target = b.url;
    await a.node.drain();
    await until(() => resyncs.length === 1);
    // The room keeps no history, so the server can't resume the cursor.
    expect(resyncs).toEqual(["history_unavailable"]);
    expect(seen).toEqual(["reconnecting", "open"]);
    expect(sub.connectionId).not.toBe(firstConnection);

    const got: string[] = [];
    room.onMessage((m) => got.push(m.event));
    await publishToRoom(redis, {
      projectId: t.project.projectId,
      room: "doc:moving",
      event: "hello",
      data: 1,
      from: { server: true },
    });
    await until(() => got.length === 1);
  });

  it("refreshes tokens before expiry without reconnecting", async () => {
    const t = await tenant();
    let calls = 0;
    const sub = client({
      refreshLeadMs: 60_000,
      getToken: () => {
        calls++;
        const now = Math.floor(Date.now() / 1000);
        return t.token({ sub: "refresher", iat: now, exp: now + 2 });
      },
    });
    await sub.whenOpen();
    const { connectionId, expiresAt } = sub;
    await until(() => calls >= 2, 3_000);
    await until(() => (sub.expiresAt ?? 0) > (expiresAt ?? 0));
    expect(sub.connectionId).toBe(connectionId);
    expect(sub.status).toBe("open");
  });

  it("reconnects with a fresh token when a refresh fails and the token expires", async () => {
    const t = await tenant();
    const strict = await node({ tokenExpiryGraceMs: 0 });
    let calls = 0;
    const errors: unknown[] = [];
    const sub = client({
      url: strict.url,
      onError: (e) => errors.push(e),
      getToken: () => {
        calls++;
        if (calls === 2) throw new Error("token service down");
        const now = Math.floor(Date.now() / 1000);
        return t.token({ sub: "expiring", iat: now, exp: now + (calls === 1 ? 2 : 600) });
      },
    });
    const room = sub.room("doc:exp");
    const resyncs: string[] = [];
    room.onResync((e) => resyncs.push(e.reason));
    await sub.whenOpen();
    const first = sub.connectionId;

    await until(() => sub.connectionId !== undefined && sub.connectionId !== first && resyncs.length === 1, 5_000);
    expect(calls).toBe(3);
    expect(errors.some((e) => String(e).includes("token service down"))).toBe(true);
    expect(room.state).toBe("joined");
  });

  it("stops on terminal close codes without reconnecting", async () => {
    const t = await tenant();
    let calls = 0;
    const sub = client({
      getToken: () => {
        calls++;
        return t.token({ sub: "terminal", iat: Math.floor(Date.now() / 1000) - 2 });
      },
    });
    const room = sub.room("doc:t");
    const left: (number | undefined)[] = [];
    room.onLeft((e) => left.push(e.code));
    await sub.whenOpen();

    await revokeRealtimeAccess({ projectId: t.project.projectId, sub: "terminal" }, redis);
    await until(() => sub.status === "ended");
    expect(sub.endReason).toMatchObject({ code: 4403, reason: "terminal_close" });
    expect(left).toEqual([4403]);
    await sleep(200);
    expect(calls).toBe(1);
    await expect(room.publish("x", 1)).rejects.toMatchObject({ code: "ended" });

    const kicked = client({ getToken: () => t.token({ sub: "kicked" }) });
    await kicked.whenOpen();
    await publishRealtimeControl(redis, {
      type: "kick",
      projectId: t.project.projectId,
      connectionId: kicked.connectionId,
      code: 4501,
      reason: "banned",
    });
    await until(() => kicked.status === "ended");
    expect(kicked.endReason).toMatchObject({ code: 4501, message: "banned" });
  });

  it("drops only the kicked room for room-scoped kicks", async () => {
    const t = await tenant();
    const sub = client({ getToken: () => t.token({ sub: "roomkick" }) });
    const kept = sub.room("doc:keep");
    const kicked = sub.room("doc:kick");
    const left: unknown[] = [];
    kicked.onLeft((e) => left.push(e));
    await sub.whenOpen();
    await until(() => kept.state === "joined" && kicked.state === "joined");

    await publishRealtimeControl(redis, {
      type: "kick",
      projectId: t.project.projectId,
      room: "doc:kick",
      code: 4500,
      reason: "moderated",
    });
    await until(() => left.length === 1);
    expect(left[0]).toMatchObject({ room: "doc:kick", code: 4500, reason: "moderated" });
    expect(kicked.state).toBe("left");
    expect(kept.state).toBe("joined");
    expect(sub.status).toBe("open");
    await expect(kicked.publish("x", 1)).rejects.toMatchObject({ code: "not_joined" });
  });

  it("bounds reconnect attempts and ends when the app denies a token", async () => {
    let calls = 0;
    const unreachable = client({
      url: "ws://127.0.0.1:9",
      reconnect: { initialDelayMs: 5, maxDelayMs: 20, maxAttempts: 3 },
      getToken: () => {
        calls++;
        return "unused";
      },
    });
    await expect(unreachable.whenOpen()).rejects.toMatchObject({ code: "ended" });
    expect(unreachable.endReason).toEqual({ reason: "max_attempts" });
    expect(calls).toBe(4);

    const errors: unknown[] = [];
    const failing = client({
      reconnect: { initialDelayMs: 5, maxDelayMs: 20, maxAttempts: 2 },
      onError: (e) => errors.push(e),
      getToken: () => {
        throw new Error("backend down");
      },
    });
    await expect(failing.whenOpen()).rejects.toBeInstanceOf(RealtimeRequestError);
    expect(failing.endReason?.reason).toBe("max_attempts");
    expect(errors).toHaveLength(3);

    const denied = client({ getToken: () => null });
    await expect(denied.whenOpen()).rejects.toMatchObject({ code: "ended" });
    expect(denied.endReason).toEqual({ reason: "unauthorized" });
  });

  it("queues publishes while reconnecting, within bounds", async () => {
    const t = await tenant();
    const [a, b] = await Promise.all([node(), node()]);
    let target = a.url;
    const sub = client({
      url: () => target,
      reconnect: { initialDelayMs: 300, maxDelayMs: 300 },
      queue: { maxMessages: 2, maxBytes: 1024, maxAgeMs: 60_000 },
      getToken: () => t.token({ sub: "queuer" }),
    });
    const room = sub.room("doc:q");
    await sub.whenOpen();
    await until(() => room.state === "joined");

    const watcher = (await connectAuthed(b.url, t.token({ sub: "watcher" }))).client;
    await join(watcher, "doc:q");

    let queued: Promise<{ seq?: string }>[] = [];
    let rejected: Promise<string>[] = [];
    sub.onStatus((status) => {
      if (status !== "reconnecting" || queued.length) return;
      queued = [
        room.publish("first", 1, { queue: true, id: "q-1" }),
        room.publish("second", 2, { queue: true, id: "q-2" }),
      ];
      rejected = [
        outcome(room.publish("third", 3, { queue: true })),
        outcome(room.publish("live-only", 4)),
        outcome(room.publish("big", "x".repeat(2_000), { queue: true })),
      ];
    });
    target = b.url;
    await a.node.drain();
    await until(() => queued.length === 2);

    expect(await Promise.all(rejected)).toEqual(["queue_full", "offline", "queue_full"]);

    const acks = await Promise.all(queued);
    expect(acks.map((ack) => ack.seq)).toEqual(["1", "2"]);
    expect((await watcher.waitFor("message", (m) => m.event === "first")).data).toBe(1);
    expect((await watcher.waitFor("message", (m) => m.event === "second")).data).toBe(2);
    watcher.close();
  });

  it("expires stale queued publishes and discards them when the user changes", async () => {
    const t = await tenant();
    const [a, b] = await Promise.all([node(), node()]);
    let target = a.url;
    let sub = "first-user";
    const created = client({
      url: () => target,
      // Reconnects 600-1200ms after the drain, after both publishes below.
      reconnect: { initialDelayMs: 1_200, maxDelayMs: 1_200 },
      queue: { maxAgeMs: 100 },
      getToken: () => t.token({ sub }),
    });
    const room = created.room("doc:stale");
    await created.whenOpen();
    await until(() => room.state === "joined");

    let stale: Promise<string> | undefined;
    let identity: Promise<string> | undefined;
    created.onStatus((status) => {
      if (status !== "reconnecting" || stale) return;
      stale = outcome(room.publish("old", 1, { queue: true }));
      setTimeout(() => {
        identity = outcome(room.publish("mine", 2, { queue: true }));
        sub = "second-user";
      }, 250);
    });
    target = b.url;
    await a.node.drain();
    await until(() => stale !== undefined && identity !== undefined, 2_000);

    // Admitting the second publish expired the first.
    expect(await stale).toBe("expired");
    expect(await identity).toBe("identity_changed");
    await created.whenOpen();
  });
});
