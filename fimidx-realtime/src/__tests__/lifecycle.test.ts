import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Redis } from "ioredis";
import WebSocket from "ws";
import { kRealtimeCloseCodes, kRealtimeProtocol } from "fimidx-core/definitions/realtime";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  connect,
  connectAuthed,
  join,
  seedTenant,
  startTestNode,
  type TestNode,
} from "./helpers.js";
import { spawnRealtimeNode } from "./spawnNode.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function readyStatus(node: { adminUrl: string }) {
  return (await fetch(`${node.adminUrl}/readyz`)).status;
}

async function waitForReady(node: { adminUrl: string }, status: number, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await readyStatus(node)) === status) return;
    if (Date.now() > deadline) throw new Error(`readyz never returned ${status}`);
    await sleep(25);
  }
}

/** Drops a node's own Redis connection and delays its reconnect. */
function dropRedisConnection(client: Redis, reconnectAfterMs: number) {
  const original = client.options.retryStrategy;
  client.options.retryStrategy = () => reconnectAfterMs;
  client.disconnect(true);
  client.once("ready", () => {
    client.options.retryStrategy = original;
  });
}

function upgradeStatus(url: string) {
  return new Promise<number>((resolve) => {
    const ws = new WebSocket(url, [kRealtimeProtocol]);
    ws.on("open", () => {
      ws.close();
      resolve(101);
    });
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.on("error", () => resolve(0));
  });
}

describe("realtime node lifecycle", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis?.close();
  });

  it("exports health, Redis and process metrics", async () => {
    const node = await startTestNode();
    try {
      expect(await readyStatus(node)).toBe(200);
      expect((await fetch(`${node.adminUrl}/livez`)).status).toBe(200);
      const metrics = await (await fetch(`${node.adminUrl}/metrics`)).text();
      for (const name of [
        "realtime_ready 1",
        "realtime_connections ",
        "realtime_redis_rtt_seconds ",
        "realtime_event_loop_lag_seconds ",
        "realtime_process_rss_bytes ",
      ]) {
        expect(metrics).toContain(name);
      }
    } finally {
      await node.close();
    }
  });

  describe("brief subscriber loss", () => {
    let node: TestNode;

    beforeAll(async () => {
      node = await startTestNode({ redisOutageCloseMs: 5_000 });
    });

    afterAll(async () => {
      await node?.close();
    });

    it("resubscribes, applies missed revocations and asks members to resync", async () => {
      const t = await seedTenant({ redis });
      const kept = (await connectAuthed(node.url, t.token({ sub: "kept" }))).client;
      const revoked = (
        await connectAuthed(node.url, t.token({ sub: "revoked", iat: Math.floor(Date.now() / 1000) - 2 }))
      ).client;
      await join(kept, "doc:1");
      await join(revoked, "doc:1");

      dropRedisConnection(node.subscriber, 300);
      await waitForReady(node, 503);
      expect(await upgradeStatus(node.url)).toBe(503);

      // Both happen while the node can't hear the control or room channels.
      await revokeRealtimeAccess({ projectId: t.project.projectId, sub: "revoked" }, redis);
      await publishToRoom(redis, {
        projectId: t.project.projectId,
        room: "doc:1",
        event: "missed",
        data: 1,
        from: { server: true },
      });

      await waitForReady(node, 200);
      expect(await kept.waitFor("resync_required", (f) => f.room === "doc:1")).toMatchObject({
        reason: "redis-recovered",
      });
      expect((await revoked.closed).code).toBe(kRealtimeCloseCodes.forbidden);

      await publishToRoom(redis, {
        projectId: t.project.projectId,
        room: "doc:1",
        event: "after",
        data: 2,
        from: { server: true },
      });
      await kept.waitFor("message", (m) => m.event === "after");
      expect(kept.frames.some((f) => f.op === "message" && f.event === "missed")).toBe(false);
      expect(node.node.metrics.get("realtime_redis_outages_total")).toBeGreaterThanOrEqual(1);
      kept.close();
    });
  });

  describe("prolonged Redis outage", () => {
    let node: TestNode;

    beforeAll(async () => {
      node = await startTestNode({ redisOutageCloseMs: 200 });
    });

    afterAll(async () => {
      await node?.close();
    });

    it("closes sockets with 1012, then accepts traffic once Redis returns", async () => {
      const t = await seedTenant({ redis });
      const { client } = await connectAuthed(node.url, t.token());

      dropRedisConnection(node.redis, 1_000);
      expect(await client.closed).toEqual({
        code: kRealtimeCloseCodes.serviceRestart,
        reason: "redis unavailable",
      });

      await waitForReady(node, 200);
      await connectAuthed(node.url, t.token());
    });
  });

  it("drains in jittered batches with 1012 and releases slots", async () => {
    const node = await startTestNode({ drain: { batchSize: 2, batchIntervalMs: 100 } });
    const t = await seedTenant({ redis });
    const clients = [];
    for (let i = 0; i < 5; i++) {
      clients.push((await connectAuthed(node.url, t.token({ sub: `d${i}` }))).client);
    }

    const closedAt: number[] = [];
    const closes = clients.map((c) =>
      c.closed.then((closed) => {
        closedAt.push(Date.now());
        return closed;
      })
    );
    const draining = node.node.drain();
    expect(await readyStatus(node)).toBe(503);
    expect(await upgradeStatus(node.url)).toBe(0);

    await draining;
    for (const closed of await Promise.all(closes)) {
      expect(closed.code).toBe(kRealtimeCloseCodes.serviceRestart);
    }
    // Three batches, each 50-150ms apart.
    expect(Math.max(...closedAt) - Math.min(...closedAt)).toBeGreaterThanOrEqual(90);

    await sleep(50);
    const slotKey = redis.keys.connectionCount("project", t.project.projectId);
    expect(await redis.redis.zcard(slotKey)).toBe(0);
    await node.close();
  });

  it("survives node processes stopping or crashing", async () => {
    const t = await seedTenant({ redis });
    const env = {
      REALTIME_CONNECTION_LEASE_MS: "1500",
      REALTIME_MAX_CONNECTIONS_PER_USER: "1",
    };
    const first = await spawnRealtimeNode(env);
    const second = await spawnRealtimeNode(env);
    try {
      // Graceful stop: clients are told to reconnect.
      const graceful = (await connectAuthed(first.url, t.token({ sub: "g" }))).client;
      const exitCode = first.stop("SIGTERM");
      expect((await graceful.closed).code).toBe(kRealtimeCloseCodes.serviceRestart);
      expect(await exitCode).toBe(0);
      await connectAuthed(second.url, t.token({ sub: "g" }));

      // Crash: the dead node's slot lingers until its lease expires.
      const crashing = await spawnRealtimeNode(env);
      const victim = (await connectAuthed(crashing.url, t.token({ sub: "c" }))).client;
      await crashing.stop("SIGKILL");
      expect((await victim.closed).code).toBe(1006);

      const early = await connect(second.url);
      early.send({ op: "auth", token: t.token({ sub: "c" }) });
      expect((await early.closed).code).toBe(kRealtimeCloseCodes.rateLimited);

      await sleep(1_600);
      await connectAuthed(second.url, t.token({ sub: "c" }));
    } finally {
      await Promise.all([first.stop(), second.stop()]);
    }
  }, 60_000);
});
