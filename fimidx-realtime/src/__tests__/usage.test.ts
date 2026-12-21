import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  readRealtimeUsage,
  realtimeUsageDay,
} from "fimidx-core/realtime/usage";
import { publishRealtimeServerMessages } from "fimidx-core/serverHelpers/realtime/realtimeActions";
import {
  getRealtimeUsage,
  syncRealtimeUsageToStore,
} from "fimidx-core/serverHelpers/realtime/realtimeUsage";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { connectAuthed, join, seedTenant, startTestNode, type TestClient } from "./helpers.js";
import { spawnRealtimeNode } from "./spawnNode.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function publish(client: TestClient, id: string, room: string) {
  client.send({ op: "publish", id, room, event: "edit", data: { id } });
  await client.waitFor("ack", (f) => f.id === id);
}

describe("realtime usage", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis?.close();
  });

  it("keeps daily totals across nodes and restarts, and copies them to Mongo", async () => {
    const t = await seedTenant({ redis });
    const { projectId } = t.project;
    const day = realtimeUsageDay();
    // Long intervals: only stops flush and sync, so totals are exact.
    const config = { usageFlushMs: 600_000, usageSyncMs: 600_000 };
    const first = await startTestNode(config);
    const second = await startTestNode(config);

    const a = (await connectAuthed(first.url, t.token({ sub: "a" }))).client;
    const b = (await connectAuthed(second.url, t.token({ sub: "b" }))).client;
    await join(a, "doc:1");
    await join(b, "doc:1");
    for (const id of ["p1", "p2", "p3"]) await publish(a, id, "doc:1");
    for (let i = 0; i < 3; i++) await b.waitFor("message");
    a.close();
    b.close();
    await Promise.all([a.closed, b.closed]);
    await first.close();
    await second.close();

    const afterFirstRun = await readRealtimeUsage(redis, { projectId, day });
    expect(afterFirstRun).toMatchObject({
      connections: 2,
      peakConnections: 2,
      publishes: 3,
      // a: join + 3 publishes, b: join. Auth frames aren't counted.
      messagesIn: 5,
    });
    // a: authenticated, joined, 3 acks and 3 cursors (it is excluded from its
    // own messages); b: authenticated, joined, 3 messages.
    expect(afterFirstRun.messagesOut).toBe(13);
    expect(afterFirstRun.bytesIn).toBeGreaterThan(0);
    expect(afterFirstRun.bytesOut).toBeGreaterThan(afterFirstRun.bytesIn);
    expect(afterFirstRun.connectionMs).toBeGreaterThan(0);

    // A restarted node adds to the same totals.
    const restarted = await startTestNode(config);
    const c = (await connectAuthed(restarted.url, t.token({ sub: "c" }))).client;
    await join(c, "doc:1");
    await publish(c, "p4", "doc:1");
    c.close();
    await c.closed;
    await restarted.close();

    await publishRealtimeServerMessages({
      projectId,
      publisher: "token:usage-test",
      messages: [
        { room: "doc:1", event: "server.saved" },
        { toUsers: ["a", "b"], event: "server.notify" },
        { room: "nope:1", event: "x" },
      ],
    });

    const totals = await readRealtimeUsage(redis, { projectId, day });
    expect(totals).toMatchObject({
      connections: 3,
      peakConnections: 2,
      // 4 socket publishes plus the server's doc:1; user rooms have no rule.
      publishes: 5,
      messagesIn: 7,
    });
    expect(totals.connectionMs).toBeGreaterThan(afterFirstRun.connectionMs);

    // Stopping nodes sync before the server publish; sync again to compare.
    await syncRealtimeUsageToStore({ ctx: redis, sinceMs: Date.now() - 86_400_000 });
    await syncRealtimeUsageToStore({ ctx: redis, sinceMs: Date.now() - 86_400_000 });
    const stored = await getRealtimeUsage({ projectId });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ ...totals, day, projectId });
    expect(stored[0].connectionMinutes).toBeCloseTo(totals.connectionMs / 60_000, 2);
  });

  it("loses at most one flush interval when a node crashes", async () => {
    const t = await seedTenant({ redis });
    const { projectId } = t.project;
    const day = realtimeUsageDay();
    const node = await spawnRealtimeNode({
      REALTIME_USAGE_FLUSH_MS: "200",
      REALTIME_USAGE_SYNC_MS: "600000",
    });
    try {
      const client = (await connectAuthed(node.url, t.token())).client;
      await join(client, "doc:crash");
      await publish(client, "c1", "doc:crash");
      await sleep(600);
      await node.stop("SIGKILL");
      await client.closed;
    } finally {
      node.child.kill("SIGKILL");
    }

    expect(await readRealtimeUsage(redis, { projectId, day })).toMatchObject({
      connections: 1,
      peakConnections: 1,
      publishes: 1,
      messagesIn: 2,
    });
  });
});
