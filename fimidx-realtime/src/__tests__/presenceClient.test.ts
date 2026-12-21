import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeClient, type RealtimeClient } from "fimidx/realtime";
import { publishRealtimeControl } from "fimidx-core/serverHelpers/realtime/realtimeRedis";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  seedTenant,
  startTestNode,
  type TestNode,
  type TestTenant,
} from "./helpers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for condition");
    await sleep(10);
  }
}

describe("realtime client presence", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let node: TestNode;
  let tenant: TestTenant;
  const clients: RealtimeClient[] = [];

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    node = await startTestNode();
    tenant = await seedTenant({
      redis,
      rules: [{ pattern: "doc:*", presence: true }],
    });
  });

  afterEach(() => {
    for (const client of clients.splice(0)) client.close();
  });

  afterAll(async () => {
    await node?.close();
    await redis?.close();
  });

  function user(
    sub: string,
    grants = [
      { room: "doc:*", ops: ["subscribe" as const, "presence" as const] },
    ],
  ) {
    const client = createRealtimeClient({
      url: node.url,
      getToken: () => tenant.token({ sub, grants, info: { name: sub } }),
      reconnect: { initialDelayMs: 40, maxDelayMs: 200 },
    });
    clients.push(client);
    return client;
  }

  it("tracks members and state from the snapshot and diffs", async () => {
    const alice = user("alice");
    const aliceRoom = alice.room("doc:sdk");
    const seen: string[][] = [];
    aliceRoom.onPresence((members) => seen.push(members.map((m) => m.sub)));
    await until(() => aliceRoom.state === "joined");
    expect(aliceRoom.presence?.map((m) => m.sub)).toEqual(["alice"]);

    const bob = user("bob");
    const bobRoom = bob.room("doc:sdk");
    await until(() => bobRoom.state === "joined");
    expect(bobRoom.presence?.map((m) => m.sub)).toEqual(["alice", "bob"]);
    await until(() => aliceRoom.presence?.length === 2);

    await bobRoom.setPresence({ status: "typing" });
    await until(
      () =>
        aliceRoom.presence?.find((m) => m.sub === "bob")?.state?.status ===
        "typing",
    );
    expect(aliceRoom.presence?.find((m) => m.sub === "bob")?.info).toEqual({
      name: "bob",
    });

    bob.close();
    await until(() => aliceRoom.presence?.length === 1);
    expect(aliceRoom.presence?.map((m) => m.sub)).toEqual(["alice"]);
    expect(seen.some((members) => members.includes("bob"))).toBe(true);
  });

  it("re-announces its state after a reconnect", async () => {
    const alice = user("alice");
    const aliceRoom = alice.room("doc:reconnect");
    await until(() => aliceRoom.state === "joined");

    const bob = user("bob");
    const bobRoom = bob.room("doc:reconnect");
    await until(() => bobRoom.state === "joined");
    await bobRoom.setPresence({ cursor: [3, 4] });
    await until(
      () =>
        aliceRoom.presence?.find((m) => m.sub === "bob")?.state?.cursor !==
        undefined,
    );

    const before = bob.connectionId;
    await publishRealtimeControl(redis, {
      type: "kick",
      projectId: tenant.project.projectId,
      connectionId: before,
      code: 1012,
      reason: "restart",
    });
    await until(
      () =>
        bob.status === "open" &&
        bob.connectionId !== before &&
        bobRoom.state === "joined",
    );
    await until(() => {
      const member = aliceRoom.presence?.find((m) => m.sub === "bob");
      return (
        member?.state?.cursor !== undefined &&
        member.connectionIds.length === 1 &&
        !member.connectionIds.includes(before ?? "")
      );
    });
    expect(bobRoom.presence?.find((m) => m.sub === "bob")?.state).toEqual({
      cursor: [3, 4],
    });
  });

  it("leaves presence undefined without the grant and rejects setPresence", async () => {
    const lurker = user("lurker", [{ room: "doc:*", ops: ["subscribe"] }]);
    const room = lurker.room("doc:none");
    await until(() => room.state === "joined");
    expect(room.presence).toBeUndefined();
    await expect(room.setPresence({ x: 1 })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
