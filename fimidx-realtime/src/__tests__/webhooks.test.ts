import { randomUUID } from "node:crypto";
import http from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { kCallbackFimidxHeaders } from "fimidx-core/definitions/callback";
import { kRealtimeWebhookGroup, type RealtimeWebhookBody } from "fimidx-core/realtime/webhooks";
import { verifyCallbackSignature } from "fimidx-core/serverHelpers/callback/callbackSignature";
import {
  getRealtimeRules,
  getRealtimeWebhookTarget,
  updateRealtimeRule,
} from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { silentLogger } from "../logger.js";
import { isBlockedAddress } from "../webhooks/ssrf.js";
import { RealtimeWebhookWorker, type RealtimeWebhookWorkerOptions } from "../webhooks/worker.js";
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

interface Received {
  path: string;
  headers: http.IncomingHttpHeaders;
  raw: string;
  body: RealtimeWebhookBody;
}

/** A real HTTP receiver; `respond` picks the status for the nth request. */
async function startReceiver(respond: (n: number) => number = () => 200) {
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        headers: req.headers,
        raw,
        body: JSON.parse(raw),
      });
      res.statusCode = respond(received.length);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    received,
    url: (path = `/${randomUUID()}`) => `http://127.0.0.1:${port}${path}`,
    events: () => received.flatMap((r) => r.body.events),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

type Receiver = Awaited<ReturnType<typeof startReceiver>>;

describe("realtime webhooks", () => {
  const leaseMs = 1_500;
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  const clients: TestClient[] = [];
  const receivers: Receiver[] = [];
  const workers: RealtimeWebhookWorker[] = [];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([
      startTestNode({ connectionLeaseMs: leaseMs }),
      startTestNode({ connectionLeaseMs: leaseMs }),
    ]);
  });

  beforeEach(async () => {
    // Keys are under this run's private prefix.
    const { keys } = redis;
    await redis.redis.del(
      keys.webhookStream(),
      keys.webhookRetry(),
      keys.webhookAttempts(),
      keys.webhookDead()
    );
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    await sleep(50);
    for (const worker of workers.splice(0)) await worker.stop();
    await Promise.all(receivers.splice(0).map((r) => r.close()));
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  async function receiver(respond?: (n: number) => number) {
    const r = await startReceiver(respond);
    receivers.push(r);
    return r;
  }

  function worker(options: Partial<RealtimeWebhookWorkerOptions> = {}) {
    const w = new RealtimeWebhookWorker({
      redis: redis.redis,
      keys: redis.keys,
      logger: silentLogger,
      consumer: `w_${randomUUID()}`,
      loadTarget: (projectId, ruleId) => getRealtimeWebhookTarget({ projectId, ruleId }),
      allowPrivateHosts: true,
      targetTtlMs: 0,
      backoffMs: () => 20,
      requestTimeoutMs: 2_000,
      ...options,
    });
    workers.push(w);
    return w;
  }

  /** Ticks the worker until `done`, like a running worker would. */
  async function pump(
    w: RealtimeWebhookWorker,
    done: () => boolean | Promise<boolean>,
    timeoutMs = 10_000
  ) {
    const deadline = Date.now() + timeoutMs;
    while (!(await done())) {
      if (Date.now() > deadline) throw new Error("Timed out pumping the webhook worker");
      const result = await w.tick();
      if (!result.processed) await sleep(20);
    }
  }

  async function connectUser(
    node: { url: string },
    tenant: TestTenant,
    sub: string,
    extra: Record<string, unknown> = {}
  ) {
    const { client } = await connectAuthed(
      node.url,
      tenant.token({
        sub,
        grants: [{ room: "*:*", ops: ["subscribe", "publish"] }],
        ...extra,
      })
    );
    clients.push(client);
    return client;
  }

  const allWebhookEvents = ["room.occupied", "room.vacated", "member.joined", "member.left"] as const;

  async function pending() {
    const summary = (await redis.redis.xpending(
      redis.keys.webhookStream(),
      kRealtimeWebhookGroup
    )) as [number, ...unknown[]];
    return Number(summary[0]);
  }

  async function streamEntries(projectId: string) {
    const all = await redis.redis.xrange(redis.keys.webhookStream(), "-", "+");
    return all.filter(([, fields]) => fields[fields.indexOf("p") + 1] === projectId);
  }

  it("delivers signed room and member events from two nodes, in order", async () => {
    const rcv = await receiver();
    const url = rcv.url("/members");
    const tenant = await seedTenant({
      redis,
      rules: [
        { pattern: "wh:*", webhookUrl: url, webhookEvents: [...allWebhookEvents] },
        { pattern: "plain:*" },
      ],
    });
    const secret = tenant.rules[0].webhookSecret!;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);

    const alice = await connectUser(a, tenant, "alice", {
      info: { name: "Alice" },
      meta: { generation: 4 },
    });
    await join(alice, "wh:one");
    const bob = await connectUser(b, tenant, "bob");
    await join(bob, "wh:one");
    alice.close();
    await sleep(100);
    bob.close();

    // No URL, no events.
    const quiet = await connectUser(a, tenant, "quiet");
    await join(quiet, "plain:room");
    quiet.close();

    const w = worker();
    await pump(w, () => rcv.events().length >= 6);
    await sleep(100);
    await w.tick();

    const events = rcv.events();
    expect(events.map((e) => e.type)).toEqual([
      "room.occupied",
      "member.joined",
      "member.joined",
      "member.left",
      "member.left",
      "room.vacated",
    ]);
    expect(new Set(events.map((e) => e.id)).size).toBe(6);
    expect(events.every((e) => e.room === "wh:one" && e.projectId === tenant.project.projectId)).toBe(true);
    expect(events[0].data).toEqual({ connections: 1 });
    expect(events[1].data).toMatchObject({
      sub: "alice",
      info: { name: "Alice" },
      meta: { generation: 4 },
    });
    expect(events[2].data).toMatchObject({ sub: "bob" });
    expect(events[5].data).toEqual({ connections: 0 });
    expect(await streamEntries(tenant.project.projectId)).toHaveLength(6);

    for (const request of rcv.received) {
      expect(request.path).toBe("/members");
      expect(request.headers[kCallbackFimidxHeaders.signature]).toBeTruthy();
      expect(request.headers["x-fimidx-delivery-id"]).toBe(request.body.id);
      expect(
        verifyCallbackSignature({
          signingSecret: secret,
          timestamp: String(request.headers[kCallbackFimidxHeaders.timestamp]),
          signature: String(request.headers[kCallbackFimidxHeaders.signature]),
          method: "POST",
          url,
          body: request.raw,
        })
      ).toBe(true);
      expect(
        verifyCallbackSignature({
          signingSecret: "0".repeat(64),
          timestamp: String(request.headers[kCallbackFimidxHeaders.timestamp]),
          signature: String(request.headers[kCallbackFimidxHeaders.signature]),
          method: "POST",
          url,
          body: request.raw,
        })
      ).toBe(false);
    }

    expect(await pending()).toBe(0);
  }, 30_000);

  it("emits client.event for client publishes only, truncating large payloads", async () => {
    const rcv = await receiver();
    const tenant = await seedTenant({
      redis,
      rules: [
        {
          pattern: "ev:*",
          clientPublish: true,
          webhookUrl: rcv.url(),
          webhookEvents: ["client.event"],
        },
      ],
    });
    const client = await connectUser(a, tenant, "carol");
    await join(client, "ev:room");
    client.send({ op: "publish", id: "p1", room: "ev:room", event: "note", data: { n: 1 } });
    await client.waitForReply("p1");
    client.send({ op: "publish", id: "p2", room: "ev:room", event: "typing", data: 1, ephemeral: true });
    await client.waitForReply("p2");
    client.send({
      op: "publish",
      id: "p3",
      room: "ev:room",
      event: "blob",
      data: { blob: "x".repeat(40_000) },
    });
    await client.waitForReply("p3");

    const w = worker();
    await pump(w, () => rcv.events().length >= 2);
    await sleep(150);
    await w.tick();
    const events = rcv.events();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: "client.event",
      room: "ev:room",
      data: { event: "note", data: { n: 1 }, from: { sub: "carol" }, seq: "1" },
    });
    expect(events[1]).toMatchObject({
      type: "client.event",
      data: { event: "blob", data: null, truncated: true, seq: "2" },
    });
  });

  it("still reports a crashed node's members leaving and the room vacating", async () => {
    const rcv = await receiver();
    const tenant = await seedTenant({
      redis,
      rules: [
        { pattern: "cr:*", webhookUrl: rcv.url(), webhookEvents: [...allWebhookEvents] },
      ],
    });
    const crashing = await spawnRealtimeNode({ REALTIME_CONNECTION_LEASE_MS: String(leaseMs) });
    const victim = await connectUser(crashing, tenant, "victim");
    await join(victim, "cr:room");

    const w = worker();
    await pump(w, () => rcv.events().length >= 2);
    expect(rcv.events().map((e) => e.type)).toEqual(["room.occupied", "member.joined"]);

    await crashing.stop("SIGKILL");
    await pump(w, () => rcv.events().length >= 4, leaseMs * 8);
    expect(rcv.events().slice(2).map((e) => e.type)).toEqual(["member.left", "room.vacated"]);
    expect(rcv.events()[2].data).toMatchObject({ sub: "victim" });
  }, 40_000);

  it("retries failures with the same delivery and event IDs, then clears its state", async () => {
    const rcv = await receiver((n) => (n < 3 ? 500 : 200));
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "rt:*", webhookUrl: rcv.url(), webhookEvents: ["room.occupied"] }],
    });
    const client = await connectUser(a, tenant, "dave");
    await join(client, "rt:room");

    const w = worker();
    await pump(w, async () => rcv.received.length >= 3 && (await pending()) === 0);
    expect(rcv.received).toHaveLength(3);
    const ids = new Set(rcv.received.map((r) => r.body.id));
    expect(ids.size).toBe(1);
    expect(new Set(rcv.received.map((r) => r.body.events[0].id)).size).toBe(1);
    expect(rcv.received.map((r) => r.headers["x-fimidx-delivery-attempt"])).toEqual(["1", "2", "3"]);
    expect(await pending()).toBe(0);
    expect(await redis.redis.zcard(redis.keys.webhookRetry())).toBe(0);
    expect(await redis.redis.hlen(redis.keys.webhookAttempts())).toBe(0);

    const log = await redis.redis.xrange(redis.keys.webhookLog(tenant.project.projectId), "-", "+");
    expect(log).toHaveLength(3);
    expect(log.map(([, f]) => f[f.indexOf("status") + 1])).toEqual(["500", "500", "200"]);
  });

  it("moves an event to the dead-letter stream after the last attempt", async () => {
    const rcv = await receiver(() => 500);
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "dl:*", webhookUrl: rcv.url(), webhookEvents: ["room.occupied"] }],
    });
    const client = await connectUser(a, tenant, "erin");
    await join(client, "dl:room");

    const w = worker({ maxAttempts: 3 });
    await pump(w, () => rcv.received.length >= 3);
    for (let i = 0; i < 5; i++) {
      await w.tick();
      await sleep(30);
    }

    expect(rcv.received).toHaveLength(3);
    const dead = await redis.redis.xrange(redis.keys.webhookDead(), "-", "+");
    expect(dead).toHaveLength(1);
    const fields = dead[0][1];
    expect(fields[fields.indexOf("reason") + 1]).toBe("HTTP 500");
    expect(fields[fields.indexOf("orig") + 1]).toBe(rcv.events()[0].id);
    expect(await pending()).toBe(0);
    expect(await redis.redis.zcard(redis.keys.webhookRetry())).toBe(0);
  });

  it("redelivers after a worker dies before acknowledging, with stable IDs for dedupe", async () => {
    const rcv = await receiver();
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "du:*", webhookUrl: rcv.url(), webhookEvents: ["room.occupied", "member.joined"] }],
    });
    const client = await connectUser(a, tenant, "frank");
    await join(client, "du:room");

    // The receiver gets the request, then the worker "crashes" before XACK.
    const crashing = worker({
      beforeAck: async () => {
        throw new Error("worker crashed");
      },
    });
    await sleep(50);
    await expect(crashing.tick()).rejects.toThrow("worker crashed");
    expect(rcv.received).toHaveLength(1);
    expect(await pending()).toBe(2);

    // A replacement takes the unacknowledged entries over.
    const replacement = worker({ visibilityMs: 0 });
    await pump(replacement, () => rcv.received.length >= 2);
    await replacement.tick();
    expect(rcv.received).toHaveLength(2);
    expect(rcv.received[1].body.id).toBe(rcv.received[0].body.id);
    expect(rcv.received[1].body.events.map((e) => e.id)).toEqual(
      rcv.received[0].body.events.map((e) => e.id)
    );
    // A receiver that dedupes on event ID applies each event once.
    expect(new Set(rcv.events().map((e) => e.id)).size).toBe(2);
    expect(await pending()).toBe(0);
  });

  it("drops events once the rule's URL is gone, and signs with a rotated secret", async () => {
    const rcv = await receiver();
    const url = rcv.url();
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "rk:*", webhookUrl: url, webhookEvents: ["member.joined"] }],
    });
    const [rule] = tenant.rules;
    const first = await connectUser(a, tenant, "gina");
    await join(first, "rk:room");

    const rotated = await updateRealtimeRule({
      ...tenant.project,
      ruleId: rule.id,
      args: { rotateWebhookSecret: true },
      redis,
    });
    expect(rotated.webhookSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(rotated.webhookSecret).not.toBe(rule.webhookSecret);
    const reads = await getRealtimeRules({ projectId: tenant.project.projectId });
    expect(reads.every((r) => r.webhookSecret === undefined)).toBe(true);
    expect(reads[0].webhookUrl).toBe(url);

    // An unrelated update keeps the secret and doesn't reveal it again.
    const kept = await updateRealtimeRule({
      ...tenant.project,
      ruleId: rule.id,
      args: { publishRatePerSec: 30 },
      redis,
    });
    expect(kept.webhookSecret).toBeUndefined();
    expect((await getRealtimeWebhookTarget({ projectId: tenant.project.projectId, ruleId: rule.id }))?.secret).toBe(
      rotated.webhookSecret
    );

    const w = worker();
    await pump(w, () => rcv.events().length >= 1);
    const request = rcv.received[0];
    const verify = (signingSecret: string) =>
      verifyCallbackSignature({
        signingSecret,
        timestamp: String(request.headers[kCallbackFimidxHeaders.timestamp]),
        signature: String(request.headers[kCallbackFimidxHeaders.signature]),
        method: "POST",
        url,
        body: request.raw,
      });
    expect(verify(rotated.webhookSecret!)).toBe(true);
    expect(verify(rule.webhookSecret!)).toBe(false);

    await updateRealtimeRule({
      ...tenant.project,
      ruleId: rule.id,
      args: { webhookUrl: null },
      redis,
    });
    expect(await getRealtimeWebhookTarget({ projectId: tenant.project.projectId, ruleId: rule.id })).toBeNull();
    const before = rcv.received.length;
    // Nodes may still hold the old rule briefly, so the event can be queued.
    const second = await connectUser(b, tenant, "hank");
    await join(second, "rk:room");
    for (let i = 0; i < 5; i++) {
      await w.tick();
      await sleep(30);
    }

    expect(rcv.received).toHaveLength(before);
    expect(await pending()).toBe(0);
  });

  it("refuses private and plain-http destinations unless explicitly allowed", async () => {
    const rcv = await receiver();
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "ss:*", webhookUrl: rcv.url(), webhookEvents: ["room.occupied"] }],
    });
    const client = await connectUser(a, tenant, "ivy");
    await join(client, "ss:room");

    const w = worker({ allowPrivateHosts: false });
    await pump(w, async () => (await redis.redis.xlen(redis.keys.webhookDead())) >= 1);
    expect(rcv.received).toHaveLength(0);
    const dead = await redis.redis.xrange(redis.keys.webhookDead(), "-", "+");
    expect(dead).toHaveLength(1);
    expect(dead[0][1][dead[0][1].indexOf("reason") + 1]).toMatch(/https/);
    expect(await pending()).toBe(0);
  });

  it("recreates its consumer group if the stream is removed", async () => {
    const rcv = await receiver();
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "ng:*", webhookUrl: rcv.url(), webhookEvents: ["member.joined"] }],
    });
    const w = worker();
    await w.tick();
    await redis.redis.del(redis.keys.webhookStream());
    await expect(w.tick()).resolves.toMatchObject({ processed: 0 });

    const client = await connectUser(a, tenant, "june");
    await join(client, "ng:room");
    await pump(w, () => rcv.events().length >= 1);
    expect(rcv.events()[0]).toMatchObject({ type: "member.joined" });
  });

  it("splits events between concurrent workers without delivering any twice", async () => {
    const rcv = await receiver();
    const tenant = await seedTenant({
      redis,
      rules: [{ pattern: "cw:*", webhookUrl: rcv.url(), webhookEvents: ["member.joined"] }],
    });
    const ruleId = tenant.rules[0].id;
    const total = 60;
    for (let i = 0; i < total; i++) {
      await redis.redis.xadd(
        redis.keys.webhookStream(),
        "*",
        "t",
        "member.joined",
        "rule",
        ruleId,
        "p",
        tenant.project.projectId,
        "r",
        "cw:room",
        "ts",
        String(Date.now()),
        "d",
        JSON.stringify({ i })
      );
    }

    const one = worker({ batchSize: 7, maxEventsPerRequest: 5 });
    const two = worker({ batchSize: 7, maxEventsPerRequest: 5 });
    await Promise.all([
      pump(one, () => rcv.events().length >= total),
      pump(two, () => rcv.events().length >= total),
    ]);
    const ids = rcv.events().map((e) => e.id);
    expect(ids).toHaveLength(total);
    expect(new Set(ids).size).toBe(total);
    expect(rcv.received.every((r) => r.body.events.length <= 5)).toBe(true);
    expect(await pending()).toBe(0);
  });
});

describe("webhook destination checks", () => {
  it("blocks loopback, private, link-local and mapped addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fc00::1",
      "fd12::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "not-an-ip",
    ]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }

    for (const address of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "2606:4700:4700::1111"]) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });
});
