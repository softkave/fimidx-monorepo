import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeClient, type RealtimeClient } from "fimidx/realtime";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { createStorageRealtimePolicyLoader } from "fimidx-core/serverHelpers/realtime/realtimePolicyLoader";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { createRealtimeNode } from "../createNode.js";
import { silentLogger } from "../logger.js";
import { connect, connectAuthed, join, seedTenant } from "./helpers.js";
import { spawnRealtimeNode } from "./spawnNode.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000, what = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(25);
  }
}

type Backend = { url: string; alive: boolean };

/**
 * A TCP front door that hands each new connection to the next live backend,
 * like a load balancer with health checks. Taking a backend out of rotation
 * doesn't touch connections it already carries.
 */
async function startBalancer() {
  const backends: Backend[] = [];
  const sockets = new Set<net.Socket>();
  let next = 0;
  const server = net.createServer((client) => {
    const live = backends.filter((b) => b.alive);
    if (!live.length) return client.destroy();
    const target = new URL(live[next++ % live.length]!.url);
    const upstream = net.connect(Number(target.port), target.hostname);
    sockets.add(client);
    sockets.add(upstream);
    client.pipe(upstream);
    upstream.pipe(client);
    const end = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on("error", end).on("close", end);
    upstream.on("error", end).on("close", end);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${port}`,
    backends,
    add(url: string) {
      const backend = { url, alive: true };
      backends.push(backend);
      return backend;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("realtime chaos", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis?.close();
  });

  it("loses nothing while nodes are rolled, replaced and crashed under publish load", async () => {
    const history = { maxLength: 10_000, retentionSec: 3_600 };
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "doc:*", clientPublish: true, history }],
    });
    const grants = [{ room: "doc:*", ops: ["subscribe" as const, "history" as const] }];
    const env = { REALTIME_CONNECTION_LEASE_MS: "1500" };
    const lb = await startBalancer();
    const nodes = new Map<string, Awaited<ReturnType<typeof spawnRealtimeNode>>>();
    const subscribers: RealtimeClient[] = [];

    const launch = async (name: string) => {
      const node = await spawnRealtimeNode(env);
      nodes.set(name, node);
      return { node, backend: lb.add(node.url) };
    };

    try {
      const first = await Promise.all(["a", "b", "c"].map(launch));
      const backendOf = new Map(["a", "b", "c"].map((name, i) => [name, first[i]!.backend]));

      type Seen = { seqs: number[]; resyncs: string[]; room: ReturnType<RealtimeClient["room"]> };
      const seen: Seen[] = [];
      for (let i = 0; i < 12; i++) {
        const client = createRealtimeClient({
          url: lb.url,
          getToken: () => tenant.token({ sub: `sub-${i}`, grants }),
          reconnect: { initialDelayMs: 30, maxDelayMs: 300 },
        });
        subscribers.push(client);
        const room = client.room("doc:chaos");
        const entry: Seen = { seqs: [], resyncs: [], room };
        room.onMessage((m) => entry.seqs.push(Number(m.seq)));
        room.onResync((e) => entry.resyncs.push(e.reason));
        seen.push(entry);
      }
      await until(() => seen.every((s) => s.room.state === "joined"), 15_000, "subscribers joining");
      let published = 0;
      let publishing = true;
      const publisher = (async () => {
        while (publishing) {
          published++;
          await publishToRoom(redis, {
            projectId: tenant.project.projectId,
            room: "doc:chaos",
            event: "tick",
            data: { i: published },
            from: { server: true },
            history,
          });
          await sleep(6);
        }
      })();

      // Rolling restart: leave rotation, drain, exit, replace.
      for (const name of ["a", "b"]) {
        backendOf.get(name)!.alive = false;
        const old = nodes.get(name)!;
        expect(await old.stop("SIGTERM")).toBe(0);
        const replacement = await launch(`${name}2`);
        backendOf.set(`${name}2`, replacement.backend);
        await sleep(200);
      }
      // Hard crash: no drain, no chance to tell clients anything.
      backendOf.get("c")!.alive = false;
      await nodes.get("c")!.stop("SIGKILL");
      backendOf.set("c2", (await launch("c2")).backend);
      await sleep(200);

      // And crash a replacement straight away, with every node recently new.
      backendOf.get("a2")!.alive = false;
      await nodes.get("a2")!.stop("SIGKILL");
      await sleep(500);
      publishing = false;
      await publisher;
      const total = published;
      expect(total).toBeGreaterThan(300);

      await until(
        () => seen.every((s) => s.seqs.length >= total),
        20_000,
        "every subscriber to catch up"
      );
      await sleep(200);

      const expected = Array.from({ length: total }, (_, i) => i + 1);
      for (const [i, s] of seen.entries()) {
        // Strictly in order, each event once, none missing, no snapshot needed.
        expect(s.seqs, `subscriber ${i}`).toEqual(expected);
        expect(s.resyncs, `subscriber ${i}`).toEqual([]);
      }

      // The crashed nodes' slots are released once their leases lapse (the
      // set is pruned lazily, so count the unexpired members).
      const slotKey = redis.keys.connectionCount("project", tenant.project.projectId);
      await until(
        async () => (await redis.redis.zcount(slotKey, Date.now(), "+inf")) === seen.length,
        8_000,
        "connection slots to settle"
      );
    } finally {
      for (const client of subscribers) client.close();
      await Promise.all([...nodes.values()].map((n) => n.stop("SIGKILL")));
      await lb.close();
    }
  }, 120_000);

  it("keeps serving open connections when the policy store is down, and fails closed for new ones", async () => {
    const real = createStorageRealtimePolicyLoader();
    let down = false;
    const guard = <T>(read: () => Promise<T>) =>
      down ? Promise.reject(new Error("policy store unavailable")) : read();
    const created = await createRealtimeNode({
      env: {
        ...process.env,
        REALTIME_HOST: "127.0.0.1",
        REALTIME_PORT: "0",
        REALTIME_ADMIN_PORT: "0",
      },
      config: { policyCacheTtlMs: 50, grantRecheckIntervalMs: 100 },
      logger: silentLogger,
      policyLoader: {
        loadKeys: (projectId) => guard(() => real.loadKeys(projectId)),
        loadRules: (projectId) => guard(() => real.loadRules(projectId)),
        loadQuota: (projectId) => guard(() => real.loadQuota!(projectId)),
      },
    });
    await created.node.start();
    const url = `ws://127.0.0.1:${created.node.port}`;

    try {
      const tenant = await seedTenant({ redis });
      const { client: member } = await connectAuthed(url, tenant.token({ sub: "member" }));
      await join(member, "doc:1");

      down = true;
      // Several cache expiries and grant rechecks go by.
      await sleep(600);

      await publishToRoom(redis, {
        projectId: tenant.project.projectId,
        room: "doc:1",
        event: "during-outage",
        data: 1,
        from: { server: true },
      });
      expect(await member.waitFor("message", (m) => m.event === "during-outage")).toBeTruthy();
      expect(member.ws.readyState).toBe(member.ws.OPEN);

      const attempt = await connect(url, { query: { pid: tenant.project.projectId } })
        .then(async (c) => {
          c.send({ op: "auth", token: tenant.token({ sub: "newcomer" }) });
          return Promise.race([
            c.waitFor("authenticated").then(() => "authenticated"),
            c.closed.then((closed) => `closed:${closed.code}`),
          ]);
        })
        .catch((error: { statusCode?: number }) => `http:${error.statusCode ?? "error"}`);
      expect(attempt).not.toBe("authenticated");

      down = false;
      await until(async () => {
        try {
          const { client } = await connectAuthed(url, tenant.token({ sub: "newcomer" }));
          client.close();
          return true;
        } catch {
          return false;
        }
      }, 5_000, "service to recover");
      member.close();
    } finally {
      await created.close();
    }
  });
});
