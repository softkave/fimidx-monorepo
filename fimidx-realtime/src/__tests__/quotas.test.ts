import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeCloseCodes } from "fimidx-core/definitions/realtime";
import { readRealtimeUsage, realtimeUsageDay } from "fimidx-core/realtime/usage";
import { publishRealtimeServerMessages } from "fimidx-core/serverHelpers/realtime/realtimeActions";
import { setRealtimeQuota } from "fimidx-core/serverHelpers/realtime/realtimeQuota";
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Fast flush and quota refresh keep the cross-node overshoot window small.
const kEnv = {
  REALTIME_USAGE_FLUSH_MS: "200",
  REALTIME_USAGE_SYNC_MS: "600000",
  REALTIME_QUOTA_CACHE_MS: "200",
};

describe("project quotas", () => {
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    [a, b] = await Promise.all([startTestNode({}, kEnv), startTestNode({}, kEnv)]);
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  const tenant = (): Promise<TestTenant> =>
    seedTenant({
      redis,
      rules: [{ pattern: "doc:*", clientPublish: true, publishRatePerSec: 1_000 }],
    });

  const setQuota = (t: TestTenant, quota: Parameters<typeof setRealtimeQuota>[0]["quota"]) =>
    setRealtimeQuota({ projectId: t.project.projectId, quota, ctx: redis });

  /** Waits past the policy invalidation, quota cache and usage flush. */
  const settle = () => sleep(600);

  const usageOf = (t: TestTenant) =>
    readRealtimeUsage(redis, { projectId: t.project.projectId, day: realtimeUsageDay() });

  /** One client sends `count` publishes, `gapMs` apart, and returns every reply. */
  async function sustained(client: TestClient, room: string, count: number, gapMs: number, tag: string) {
    const ids = Array.from({ length: count }, (_, i) => `${tag}-${i}`);
    const replies = ids.map((id) => client.waitForReply(id, 15_000));
    for (const id of ids) {
      client.send({ op: "publish", id, room, event: "e", data: 1 });
      await sleep(gapMs);
    }
    return Promise.all(replies);
  }

  it("stops accepting publishes at the daily quota, exactly on one node", async () => {
    const t = await tenant();
    await setQuota(t, { dailyPublishes: 25 });
    await settle();
    const { client } = await connectAuthed(a.url, t.token({ sub: "solo" }));
    await join(client, "doc:1");

    const replies = await sustained(client, "doc:1", 40, 5, "solo");
    const acks = replies.filter((r) => r.op === "ack");
    const denied = replies.filter((r) => r.op === "error");
    expect(acks).toHaveLength(25);
    expect(denied).toHaveLength(15);
    for (const reply of denied) {
      expect(reply).toMatchObject({ code: "quota_exceeded", retryable: false });
      const retryAfterMs = (reply as { retryAfterMs?: number }).retryAfterMs ?? 0;
      expect(retryAfterMs).toBeGreaterThan(0);
      expect(retryAfterMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    }

    // Denied publishes are not billed: usage matches what was accepted.
    await settle();
    expect((await usageOf(t)).publishes).toBe(25);
    expect(a.node.metrics.get("realtime_quota_denials_total", { kind: "daily_publishes" })).toBe(15);
  });

  it("holds the quota across two nodes under sustained load, within the refresh window", async () => {
    const t = await tenant();
    const quota = 60;
    await setQuota(t, { dailyPublishes: quota });
    await settle();
    const clients = await Promise.all([
      connectAuthed(a.url, t.token({ sub: "u1" })),
      connectAuthed(a.url, t.token({ sub: "u2" })),
      connectAuthed(b.url, t.token({ sub: "u3" })),
    ]);
    await Promise.all(clients.map(({ client }) => join(client, "doc:1")));

    // About 3 x 40/s for 1.5s: three times the quota.
    const results = (
      await Promise.all(
        clients.map(({ client }, i) => sustained(client, "doc:1", 60, 25, `c${i}`)),
      )
    ).flat();
    const accepted = results.filter((r) => r.op === "ack").length;
    const denied = results.filter((r) => r.op === "error");
    expect(accepted + denied.length).toBe(180);
    expect(denied.every((r) => (r as { code?: string }).code === "quota_exceeded")).toBe(true);

    // Never under the quota while load lasts; over only by what the other
    // node admitted within one refresh (200ms) plus one flush (200ms).
    expect(accepted).toBeGreaterThanOrEqual(quota);
    expect(accepted).toBeLessThanOrEqual(quota + 40);

    // Once usage has settled, nothing more gets in on either node.
    await settle();
    const after = await Promise.all(
      clients.map(({ client }, i) => sustained(client, "doc:1", 3, 5, `late${i}`)),
    );
    expect(after.flat().every((r) => r.op === "error")).toBe(true);
    expect((await usageOf(t)).publishes).toBe(accepted);
  });

  it("applies the same quota to server publishes and isolates projects", async () => {
    const t = await tenant();
    const other = await tenant();
    await setQuota(t, { dailyPublishes: 3 });
    await setQuota(other, { dailyPublishes: 1_000 });
    await settle();

    const publish = (projectId: string, n: number) =>
      publishRealtimeServerMessages({
        projectId,
        publisher: `token:quota-${projectId}`,
        messages: Array.from({ length: n }, (_, i) => ({ room: "doc:1", event: "s", id: `s${i}` })),
      });

    const first = await publish(t.project.projectId, 5);
    expect(first.map((r) => r.status)).toEqual(["published", "published", "published", "error", "error"]);
    expect(first[3]).toMatchObject({ error: { code: "quota_exceeded", retryable: false } });
    expect((await usageOf(t)).publishes).toBe(3);

    // The quota is spent, so later calls are refused outright.
    const second = await publish(t.project.projectId, 1);
    expect(second[0].status).toBe("error");
    expect((await publish(other.project.projectId, 5)).every((r) => r.status === "published")).toBe(true);

    // Sockets share the same quota as the server.
    const { client } = await connectAuthed(a.url, t.token({ sub: "s" }));
    await join(client, "doc:1");
    const [reply] = await sustained(client, "doc:1", 1, 1, "sock");
    expect(reply).toMatchObject({ op: "error", code: "quota_exceeded" });
  });

  it("raising or clearing a quota takes effect without a restart", async () => {
    const t = await tenant();
    await setQuota(t, { dailyPublishes: 0 });
    await settle();
    const { client } = await connectAuthed(a.url, t.token({ sub: "zero" }));
    await join(client, "doc:1");
    expect((await sustained(client, "doc:1", 1, 1, "z0"))[0]).toMatchObject({ code: "quota_exceeded" });

    await setQuota(t, {});
    await settle();
    expect((await sustained(client, "doc:1", 1, 1, "z1"))[0].op).toBe("ack");
  });

  it("overrides the project message rate", async () => {
    const t = await tenant();
    await setQuota(t, { messagesPerSec: 5 });
    await settle();
    const { client } = await connectAuthed(a.url, t.token({ sub: "burst" }));
    await join(client, "doc:1");

    const replies = await sustained(client, "doc:1", 40, 0, "burst");
    const accepted = replies.filter((r) => r.op === "ack").length;
    // A burst of 5 plus what refills while the loop runs.
    expect(accepted).toBeGreaterThanOrEqual(5);
    expect(accepted).toBeLessThan(15);
    expect(replies.filter((r) => r.op === "error").every((r) => (r as { code?: string }).code === "rate_limited")).toBe(true);
  });

  it("caps concurrent connections per project, across nodes", async () => {
    const t = await tenant();
    await setQuota(t, { maxConnections: 2 });
    await settle();
    const first = (await connectAuthed(a.url, t.token({ sub: "c1" }))).client;
    await connectAuthed(b.url, t.token({ sub: "c2" }));

    const third = await connect(a.url);
    third.send({ op: "auth", token: t.token({ sub: "c3" }) });
    expect(await third.closed).toEqual({
      code: kRealtimeCloseCodes.rateLimited,
      reason: "project connection limit",
    });
    expect(a.node.metrics.get("realtime_quota_denials_total", { kind: "max_connections" })).toBeGreaterThan(0);

    first.close();
    await first.closed;
    await sleep(100);
    await connectAuthed(b.url, t.token({ sub: "c3" }));

    // Another project keeps the platform default.
    const other = await tenant();
    for (let i = 0; i < 3; i++) await connectAuthed(a.url, other.token({ sub: `o${i}` }));
  });

  it("refuses new connections once the daily connection time is used", async () => {
    const t = await tenant();
    // 0.01 minutes is 600ms of connection time.
    await setQuota(t, { dailyConnectionMinutes: 0.01 });
    await settle();
    const { client } = await connectAuthed(a.url, t.token({ sub: "long" }));
    await sleep(1_000);
    expect((await usageOf(t)).connectionMs).toBeGreaterThanOrEqual(600);

    const next = await connect(b.url);
    next.send({ op: "auth", token: t.token({ sub: "next" }) });
    expect(await next.closed).toEqual({
      code: kRealtimeCloseCodes.rateLimited,
      reason: "quota exceeded",
    });
    // Open connections aren't cut off.
    expect(client.ws.readyState).toBe(client.ws.OPEN);

    await setQuota(t, { dailyConnectionMinutes: 0 });
    await settle();
    const blocked = await connect(a.url);
    blocked.send({ op: "auth", token: t.token({ sub: "blocked" }) });
    expect((await blocked.closed).reason).toBe("quota exceeded");
  });
});
