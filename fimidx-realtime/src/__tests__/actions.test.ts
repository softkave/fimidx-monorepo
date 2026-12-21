import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeCloseCodes } from "fimidx-core/definitions/realtime";
import { getRealtimeRoomConnectionCount } from "fimidx-core/realtime/membership";
import {
  getRealtimeActiveRooms,
  kickRealtimeConnections,
  publishRealtimeServerMessages,
} from "fimidx-core/serverHelpers/realtime/realtimeActions";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("realtime server actions on two nodes", () => {
  const leaseMs = 1_500;
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let tenant: TestTenant;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([
      startTestNode({ connectionLeaseMs: leaseMs }),
      startTestNode({ connectionLeaseMs: leaseMs }),
    ]);
    tenant = await seedTenant({
      redis,
      rules: [
        { pattern: "doc:*", clientPublish: true, maxPayloadBytes: 256 },
        { pattern: "user:*" },
      ],
    });
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  const grants = [
    { room: "doc:*", ops: ["subscribe" as const, "publish" as const] },
    { room: "user:*", ops: ["subscribe" as const] },
  ];

  async function client(node: TestNode, claims: { sub?: string } = {}) {
    return connectAuthed(node.url, tenant.token({ grants, ...claims }));
  }

  const projectId = () => tenant.project.projectId;
  const roomCount = (room: string) =>
    getRealtimeRoomConnectionCount(redis, projectId(), room);

  function messages(c: TestClient, event: string) {
    return c.frames.filter(
      (f): f is Extract<typeof f, { op: "message" }> =>
        f.op === "message" && f.event === event,
    );
  }

  it("tracks active rooms across nodes and frees them on leave and close", async () => {
    const x = (await client(a)).client;
    const y = (await client(b)).client;
    await Promise.all([
      join(x, "doc:active"),
      join(y, "doc:active"),
      join(y, "doc:other"),
    ]);

    await expect.poll(() => roomCount("doc:active")).toBe(2);
    const listed = await getRealtimeActiveRooms(
      { projectId: projectId(), pattern: "doc:*" },
      redis,
    );
    expect(listed.rooms).toEqual(
      expect.arrayContaining([
        { room: "doc:active", connections: 2 },
        { room: "doc:other", connections: 1 },
      ]),
    );

    x.send({ op: "leave", id: "l1", room: "doc:active" });
    await x.waitFor("left", (f) => f.id === "l1");
    await expect.poll(() => roomCount("doc:active")).toBe(1);
    y.close();
    await expect.poll(() => roomCount("doc:active")).toBe(0);
    await expect.poll(() => roomCount("doc:other")).toBe(0);
    x.close();
  });

  it("frees a crashed node's rooms once its lease expires", async () => {
    const crashing = await spawnRealtimeNode({
      REALTIME_CONNECTION_LEASE_MS: String(leaseMs),
    });
    const victim = (await connectAuthed(crashing.url, tenant.token({ grants })))
      .client;
    await join(victim, "doc:crash");
    await expect.poll(() => roomCount("doc:crash")).toBe(1);

    await crashing.stop("SIGKILL");
    await sleep(leaseMs / 2);
    expect(await roomCount("doc:crash")).toBe(1);
    await expect
      .poll(() => roomCount("doc:crash"), {
        timeout: leaseMs * 4,
        interval: 200,
      })
      .toBe(0);
  }, 30_000);

  it("publishes from the backend to both nodes, honouring exclude and toUsers", async () => {
    const room = "doc:server-publish";
    const { client: x, authenticated } = await client(a, { sub: "alice" });
    const { client: y } = await client(b, { sub: "bob" });
    await Promise.all([
      join(x, room),
      join(y, room),
      join(x, "user:alice"),
      join(y, "user:bob"),
    ]);

    const results = await publishRealtimeServerMessages({
      projectId: projectId(),
      publisher: "token:test",
      ctx: redis,
      messages: [
        {
          room,
          event: "server.saved",
          data: { v: 1 },
          id: "save-1",
          excludeConnectionId: authenticated.connectionId,
        },
        { toUsers: ["alice", "bob"], event: "server.notify", data: { n: 1 } },
        { room: "doc:big", event: "big", data: "x".repeat(300) },
        { room: "nomatch:1", event: "x", data: 1 },
        { room, event: "server.saved", data: { v: 2 }, id: "save-1" },
      ],
    });
    expect(results.map((r) => [r.room, r.status])).toEqual([
      [room, "published"],
      ["user:alice", "published"],
      ["user:bob", "published"],
      ["doc:big", "error"],
      ["nomatch:1", "error"],
      [room, "error"],
    ]);
    expect(results[3]).toMatchObject({ error: { code: "payload_too_large" } });
    expect(results[4]).toMatchObject({ error: { code: "forbidden" } });
    expect(results[5]).toMatchObject({ error: { code: "publish_conflict" } });

    const saved = await y.waitFor("message", (m) => m.event === "server.saved");
    expect(saved).toMatchObject({ data: { v: 1 }, from: { server: true } });
    await x.waitFor("cursor", (f) => f.room === room);
    expect(messages(x, "server.saved")).toHaveLength(0);

    await x.waitFor(
      "message",
      (m) => m.event === "server.notify" && m.room === "user:alice",
    );
    await y.waitFor(
      "message",
      (m) => m.event === "server.notify" && m.room === "user:bob",
    );

    const retry = await publishRealtimeServerMessages({
      projectId: projectId(),
      publisher: "token:test",
      ctx: redis,
      messages: [
        {
          room,
          event: "server.saved",
          data: { v: 1 },
          id: "save-1",
          excludeConnectionId: authenticated.connectionId,
        },
      ],
    });
    expect(retry[0]).toMatchObject({
      status: "duplicate",
      seq: (results[0] as { seq: string }).seq,
    });

    x.close();
    y.close();
  });

  it("kicks only connections matching every filter, on any node", async () => {
    const room = "doc:kick";
    const carolA = await client(a, { sub: "carol" });
    const carolB = await client(b, { sub: "carol" });
    const dave = await client(b, { sub: "dave" });
    for (const { client: c } of [carolA, carolB, dave]) {
      await join(c, room);
      await join(c, "doc:keep");
    }

    await kickRealtimeConnections(
      {
        projectId: projectId(),
        sub: "carol",
        room,
        code: 4501,
        reason: "moderated",
      },
      redis,
    );
    for (const { client: c } of [carolA, carolB]) {
      const left = await c.waitFor("left", (f) => f.room === room);
      expect(left).toMatchObject({ code: 4501, reason: "moderated" });
    }
    await expect.poll(() => roomCount(room)).toBe(1);
    expect(await roomCount("doc:keep")).toBe(3);

    await kickRealtimeConnections(
      {
        projectId: projectId(),
        connectionId: carolB.authenticated.connectionId,
        code: 4599,
        reason: "bye",
      },
      redis,
    );
    expect((await carolB.client.closed).code).toBe(4599);
    await expect.poll(() => roomCount("doc:keep")).toBe(2);
    expect(
      carolA.client.frames.some(
        (f) => f.op === "left" && f.room === "doc:keep",
      ),
    ).toBe(false);

    for (const { client: c } of [carolA, dave]) c.close();
  });

  it("revokes a user's access on every node", async () => {
    const erin1 = await client(a, { sub: "erin" });
    const erin2 = await client(b, { sub: "erin" });
    const frank = await client(b, { sub: "frank" });
    for (const { client: c } of [erin1, erin2, frank])
      await join(c, "doc:revoke");

    await revokeRealtimeAccess({ projectId: projectId(), sub: "erin" }, redis);
    for (const { client: c } of [erin1, erin2]) {
      expect((await c.closed).code).toBe(kRealtimeCloseCodes.forbidden);
    }
    await expect.poll(() => roomCount("doc:revoke")).toBe(1);
    expect(frank.client.ws.readyState).toBe(frank.client.ws.OPEN);
    frank.client.close();
  });
});
