import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeClient, type RealtimeClient } from "fimidx/realtime";
import { kRealtimeLimits } from "fimidx-core/definitions/realtime";
import { deleteRealtimeSubjectEvents } from "fimidx-core/realtime/history";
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

describe("realtime history on two nodes", () => {
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let tenant: TestTenant;
  const sdkClients: RealtimeClient[] = [];

  const all = [
    {
      room: "doc:*",
      ops: ["subscribe" as const, "publish" as const, "history" as const],
    },
    {
      room: "plain:*",
      ops: ["subscribe" as const, "publish" as const, "history" as const],
    },
  ];
  const noHistoryGrant = [
    { room: "doc:*", ops: ["subscribe" as const, "publish" as const] },
  ];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([startTestNode(), startTestNode()]);
    tenant = await seedTenant({
      redis,
      rules: [
        {
          pattern: "doc:*",
          clientPublish: true,
          publishRatePerSec: 1_000,
          history: { maxLength: 20, retentionSec: 3_600 },
        },
        { pattern: "plain:*", clientPublish: true },
      ],
    });
  });

  afterEach(() => {
    for (const client of sdkClients.splice(0)) client.close();
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  const user = (node: { url: string }, sub: string, grants = all) =>
    connectAuthed(node.url, tenant.token({ sub, grants })).then(
      (r) => r.client,
    );

  async function publish(c: TestClient, room: string, n: number, from = 1) {
    for (let i = from; i < from + n; i++) {
      c.send({
        op: "publish",
        id: `${room}-${i}`,
        room,
        event: "note",
        data: { i },
      });
      expect((await c.waitForReply(`${room}-${i}`)).op).toBe("ack");
    }
  }

  async function history(
    c: TestClient,
    room: string,
    params: { before?: string; limit?: number } = {},
  ) {
    const id = `h-${Math.random().toString(36).slice(2)}`;
    c.send({ op: "history", id, room, ...params });
    return c.waitFor("history", (f) => f.id === id);
  }

  it("serves events published through another node, newest page first", async () => {
    const room = "doc:basic";
    const writer = await user(a, "writer");
    await join(writer, room);
    await publish(writer, room, 6);

    const reader = await user(b, "reader");
    await join(reader, room);
    const page = await history(reader, room, { limit: 4 });
    expect(page.items.map((i) => i.seq)).toEqual(["3", "4", "5", "6"]);
    expect(page.items[3]).toMatchObject({
      event: "note",
      data: { i: 6 },
      from: { sub: "writer" },
    });
    expect(page.hasMore).toBe(true);
    expect(page.gap).toBeUndefined();

    const older = await history(reader, room, {
      limit: 4,
      before: page.items[0].seq,
    });
    expect(older.items.map((i) => i.seq)).toEqual(["1", "2"]);
    expect(older.hasMore).toBe(false);
    writer.close();
    reader.close();
  });

  it("trims to the rule's length", async () => {
    const room = "doc:trim";
    const writer = await user(a, "writer");
    await join(writer, room);
    await publish(writer, room, 25);
    const page = await history(writer, room, { limit: 100 });
    expect(page.items.map((i) => i.seq)).toEqual(
      Array.from({ length: 20 }, (_, i) => String(i + 6)),
    );
    expect(page.hasMore).toBe(false);
    expect(page.gap).toBeUndefined();
    writer.close();
  });

  it("requires a join, the grant and a rule with history", async () => {
    const room = "doc:access";
    const writer = await user(a, "writer");
    await join(writer, room);
    await publish(writer, room, 1);

    const stranger = await user(b, "stranger");
    stranger.send({ op: "history", id: "h1", room });
    expect(await stranger.waitForReply("h1")).toMatchObject({
      code: "not_joined",
    });

    const ungranted = await user(b, "ungranted", noHistoryGrant);
    await join(ungranted, room);
    ungranted.send({ op: "history", id: "h2", room });
    expect(await ungranted.waitForReply("h2")).toMatchObject({
      code: "forbidden",
    });

    const plain = await user(b, "plain");
    await join(plain, "plain:1");
    plain.send({ op: "history", id: "h3", room: "plain:1" });
    expect(await plain.waitForReply("h3")).toMatchObject({
      code: "history_unavailable",
    });
    for (const c of [writer, stranger, ungranted, plain]) c.close();
  });

  it("flags a gap after a user's events are deleted", async () => {
    const room = "doc:erase";
    const alice = await user(a, "alice");
    const bob = await user(b, "bob");
    await Promise.all([join(alice, room), join(bob, room)]);
    await publish(alice, room, 1);
    await publish(bob, room, 1);
    await publish(alice, room, 1, 2);
    await publish(bob, room, 1, 2);

    expect(
      await deleteRealtimeSubjectEvents(redis, {
        projectId: tenant.project.projectId,
        sub: "alice",
      }),
    ).toEqual({ deleted: 2 });

    const page = await history(bob, room);
    expect(page.items.map((i) => i.seq)).toEqual(["2", "4"]);
    expect(
      page.items.every((i) => "sub" in i.from && i.from.sub === "bob"),
    ).toBe(true);
    expect(page.gap).toBe(true);
    alice.close();
    bob.close();
  });

  it("limits how fast history can be read", async () => {
    const room = "doc:rate";
    const c = await user(a, "reader");
    await join(c, room);
    const total = kRealtimeLimits.historyReadsPerSec * 4;
    const ids = Array.from({ length: total }, (_, i) => `r${i}`);
    for (const id of ids) c.send({ op: "history", id, room });
    const replies = await Promise.all(
      ids.map((id) =>
        Promise.race([
          c.waitFor("history", (f) => f.id === id).then(() => "ok"),
          c.waitForReply(id).then((r) => (r.op === "error" ? r.code : r.op)),
        ]),
      ),
    );
    expect(replies).toContain("rate_limited");
    expect(replies).toContain("ok");
    c.close();
  });

  it("pages through history from the SDK", async () => {
    const room = "doc:sdk";
    const writer = await user(a, "writer");
    await join(writer, room);
    await publish(writer, room, 5);

    const client = createRealtimeClient({
      url: b.url,
      getToken: () => tenant.token({ sub: "sdk", grants: all }),
    });
    sdkClients.push(client);
    const sdkRoom = client.room(room);
    await new Promise<void>((resolve) => sdkRoom.onJoined(() => resolve()));

    const first = await sdkRoom.history({ limit: 3 });
    expect(first.items.map((i) => i.seq)).toEqual(["3", "4", "5"]);
    expect(first).toMatchObject({ hasMore: true, gap: false });
    const second = await sdkRoom.history({
      limit: 3,
      before: first.items[0].seq,
    });
    expect(second.items.map((i) => i.seq)).toEqual(["1", "2"]);
    expect(second.hasMore).toBe(false);
    writer.close();
  });
});
