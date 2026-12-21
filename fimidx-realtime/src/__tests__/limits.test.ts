import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  kRealtimeCloseCodes,
  kRealtimeLimits,
  kRealtimeProtocol,
} from "fimidx-core/definitions/realtime";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  connect,
  connectAuthed,
  join,
  seedTenant,
  startTestNode,
  type TestClient,
  type TestNode,
  type TestTenant,
} from "./helpers.js";

const kLimitsEnv = {
  REALTIME_MAX_CONNECTIONS_PER_USER: "2",
  REALTIME_MAX_CONNECTIONS_PER_PROJECT: "4",
  REALTIME_USER_MESSAGES_PER_SEC: "5",
  REALTIME_PROJECT_MESSAGES_PER_SEC: "8",
  REALTIME_CONNECTION_BYTES_PER_SEC: "4096",
  REALTIME_USER_BYTES_PER_SEC: "1000000",
  REALTIME_PROJECT_BYTES_PER_SEC: "10000000",
  REALTIME_MAX_BACKPRESSURE_BYTES: String(64 * 1024),
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends publishes and collects each one's ack or error by id. */
async function publishAll(client: TestClient, room: string, ids: string[], data: unknown = 1) {
  for (const id of ids) client.send({ op: "publish", id, room, event: "e", data });
  return Promise.all(ids.map((id) => client.waitForReply(id)));
}

function upgradeStatus(url: string) {
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(url, [kRealtimeProtocol]);
    ws.on("open", () => {
      ws.close();
      resolve(101);
    });
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.on("error", reject);
  });
}

describe("realtime limits and backpressure", () => {
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([startTestNode({}, kLimitsEnv), startTestNode({}, kLimitsEnv)]);
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  function tenant(): Promise<TestTenant> {
    return seedTenant({
      redis,
      rules: [
        { pattern: "doc:*", clientPublish: true, publishRatePerSec: 1_000 },
        { pattern: "slow:*", clientPublish: true, publishRatePerSec: 2 },
      ],
    });
  }

  it("caps connections per user across nodes and frees slots on close", async () => {
    const t = await tenant();
    const token = t.token({ sub: "capped" });
    const first = (await connectAuthed(a.url, token)).client;
    await connectAuthed(b.url, token);

    const third = await connect(a.url);
    third.send({ op: "auth", token });
    expect(await third.closed).toEqual({
      code: kRealtimeCloseCodes.rateLimited,
      reason: "user connection limit",
    });

    first.close();
    await first.closed;
    await sleep(50);
    await connectAuthed(b.url, token);
  });

  it("caps connections per project", async () => {
    const t = await tenant();
    for (let i = 0; i < 4; i++) {
      await connectAuthed(i % 2 ? a.url : b.url, t.token({ sub: `u${i}` }));
    }

    const extra = await connect(a.url);
    extra.send({ op: "auth", token: t.token({ sub: "u-extra" }) });
    expect(await extra.closed).toEqual({
      code: kRealtimeCloseCodes.rateLimited,
      reason: "project connection limit",
    });
  });

  it("limits publishes per room rule with retry hints", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(a.url, t.token({ grants: [{ room: "slow:*", ops: ["subscribe", "publish"] }] }));
    await join(client, "slow:1");

    const results = await publishAll(client, "slow:1", ["p1", "p2", "p3"]);
    expect(results.map((r) => r.op)).toEqual(["ack", "ack", "error"]);
    const denied = results[2];
    expect(denied).toMatchObject({ code: "rate_limited", retryable: true });
    const retryAfterMs = (denied as { retryAfterMs?: number }).retryAfterMs ?? 0;
    expect(retryAfterMs).toBeGreaterThan(0);

    await sleep(retryAfterMs + 20);
    const [retried] = await publishAll(client, "slow:1", ["p3"]);
    expect(retried.op).toBe("ack");
  });

  it("limits a user's messages across nodes", async () => {
    const t = await tenant();
    const token = t.token({ sub: "chatty" });
    const onA = (await connectAuthed(a.url, token)).client;
    const onB = (await connectAuthed(b.url, token)).client;
    await join(onA, "doc:1");
    await join(onB, "doc:1");

    const results = (
      await Promise.all([
        publishAll(onA, "doc:1", ["a1", "a2", "a3", "a4"]),
        publishAll(onB, "doc:1", ["b1", "b2", "b3", "b4"]),
      ])
    ).flat();
    const acks = results.filter((r) => r.op === "ack").length;
    expect(acks).toBeGreaterThanOrEqual(5);
    expect(acks).toBeLessThanOrEqual(6);
    for (const r of results.filter((r) => r.op === "error")) {
      expect(r).toMatchObject({ code: "rate_limited", retryable: true });
    }
  });

  it("limits a project's messages across users", async () => {
    const t = await tenant();
    const clients = await Promise.all(
      ["x", "y", "z"].map(async (sub, i) => {
        const { client } = await connectAuthed(i % 2 ? a.url : b.url, t.token({ sub }));
        await join(client, "doc:p");
        return client;
      })
    );
    const results = (
      await Promise.all(
        clients.map((client, i) => publishAll(client, "doc:p", [0, 1, 2, 3].map((n) => `${i}-${n}`)))
      )
    ).flat();
    const acks = results.filter((r) => r.op === "ack").length;
    expect(acks).toBeGreaterThanOrEqual(8);
    expect(acks).toBeLessThanOrEqual(9);
    expect(a.node.metrics.get("realtime_rate_limited_total", { scope: "project_messages" }) +
      b.node.metrics.get("realtime_rate_limited_total", { scope: "project_messages" })).toBeGreaterThan(0);
  });

  it("drops inbound frames over the connection byte rate and throttles the errors", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(a.url, t.token());
    await join(client, "doc:bytes");
    const data = "x".repeat(1_500);
    for (let i = 0; i < 12; i++) {
      client.send({ op: "publish", id: `big-${i}`, room: "doc:bytes", event: "e", data });
    }

    const error = await client.waitFor("error", (f) => !f.id);
    expect(error).toMatchObject({ code: "rate_limited", retryable: true });
    expect(error.retryAfterMs).toBeGreaterThan(0);
    await sleep(300);
    expect(client.frames.filter((f) => f.op === "error" && !f.id)).toHaveLength(0);
    const acked = client.frames.filter((f) => f.op === "ack").length;
    expect(acked).toBeGreaterThanOrEqual(4);
    expect(acked).toBeLessThanOrEqual(6);
    client.close();
  });

  it("caps rooms per connection", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(a.url, t.token());
    // Batches stay under the per-connection pending-frame cap.
    for (let start = 0; start < kRealtimeLimits.maxRoomsPerConnection; start += 50) {
      const ids: string[] = [];
      for (let i = start; i < Math.min(start + 50, kRealtimeLimits.maxRoomsPerConnection); i++) {
        ids.push(`j${i}`);
        client.send({ op: "join", id: `j${i}`, room: `doc:r${i}` });
      }
      await Promise.all(ids.map((id) => client.waitFor("joined", (f) => f.id === id)));
    }
    client.send({ op: "join", id: "over", room: "doc:over" });
    expect(await client.waitFor("error", (f) => f.id === "over")).toMatchObject({
      code: "room_limit",
    });
    client.close();
  });

  it("closes slow consumers without stalling other members", async () => {
    const t = await tenant();
    const slow = (await connectAuthed(b.url, t.token({ sub: "slow" }))).client;
    const fast = (await connectAuthed(b.url, t.token({ sub: "fast" }))).client;
    await join(slow, "doc:flood");
    await join(fast, "doc:flood");
    (slow.ws as unknown as { _socket: { pause(): void } })._socket.pause();

    const before = b.node.metrics.get("realtime_backpressure_closes_total");
    const count = 400;
    const data = "y".repeat(50_000);
    let received = 0;
    const allReceived = new Promise<void>((resolve) => {
      fast.ws.on("message", () => {
        if (++received === count) resolve();
      });
    });
    for (let i = 0; i < count; i++) {
      await publishToRoom(redis, {
        projectId: t.project.projectId,
        room: "doc:flood",
        event: "chunk",
        data,
        from: { server: true },
        ephemeral: true,
      });
    }

    await allReceived;
    expect(b.node.metrics.get("realtime_backpressure_closes_total")).toBeGreaterThan(before);
    (slow.ws as unknown as { _socket: { resume(): void } })._socket.resume();
    await slow.closed;
    fast.close();
  }, 30_000);
});

describe("realtime node admission", () => {
  let node: TestNode;

  beforeAll(async () => {
    node = await startTestNode({}, {
      REALTIME_MAX_CONNECTIONS_PER_NODE: "2",
      REALTIME_UPGRADES_PER_IP_PER_10S: "4",
    });
  });

  afterAll(async () => {
    await node?.close();
  });

  it("rejects upgrades over node capacity and the per-IP upgrade rate", async () => {
    const one = await connect(node.url);
    const two = await connect(node.url);
    expect(await upgradeStatus(node.url)).toBe(503);

    one.close();
    await one.closed;
    await sleep(50);
    const three = await connect(node.url);
    expect(await upgradeStatus(node.url)).toBe(429);
    two.close();
    three.close();
  });
});
