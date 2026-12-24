import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  createRedisClient,
  waitForRedisReady,
} from "fimidx-core/db/fimidx.redis";
import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import {
  decodeControlMessage,
  type IRealtimeControlMessage,
} from "fimidx-core/realtime/control";
import { RealtimeMembershipRegistry } from "fimidx-core/realtime/membership";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import { RealtimeRevocations } from "fimidx-core/realtime/revocations";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addRealtimeRuleEndpoint } from "../addRealtimeRuleEndpoint";
import { getRealtimeRoomsEndpoint } from "../getRealtimeRoomsEndpoint";
import { kickRealtimeEndpoint } from "../kickRealtimeEndpoint";
import { publishRealtimeEndpoint } from "../publishRealtimeEndpoint";
import { revokeRealtimeEndpoint } from "../revokeRealtimeEndpoint";
import {
  call,
  outcome,
  seedRealtimeTestOrg,
} from "./realtimeEndpointTestUtils";

describe("realtime action endpoints", () => {
  const keys = new RealtimeRedisKeys(getRedisConfig().keyPrefix);
  let projectA: string;
  let projectB: string;
  let publisher: IClientToken;
  let otherPublisher: IClientToken;
  let reader: IClientToken;
  let kicker: IClientToken;
  let subscriber: ReturnType<typeof createRedisClient>;
  let redis: ReturnType<typeof createRedisClient>;
  const control: IRealtimeControlMessage[] = [];

  beforeAll(async () => {
    const org = await seedRealtimeTestOrg();
    ({ projectA, projectB } = org);
    const { realtime } = kFimidxPermissions;
    const configurer = await org.token([realtime.configure]);
    publisher = await org.token([realtime.publish]);
    otherPublisher = await org.token([realtime.publish]);
    reader = await org.token([realtime.read]);
    kicker = await org.token([realtime.kick]);
    await call(addRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      pattern: "doc:*",
      maxPayloadBytes: 128,
    });
    await call(addRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      pattern: "user:*",
    });

    redis = createRedisClient({ name: "realtime-actions-test" });
    subscriber = createRedisClient({
      name: "realtime-actions-sub",
      enableOfflineQueue: true,
    });
    await Promise.all([
      waitForRedisReady(redis),
      waitForRedisReady(subscriber),
    ]);
    await subscriber.subscribe(keys.controlChannel());
    subscriber.on("message", (_channel, raw) => {
      const message = decodeControlMessage(raw);
      if (message) control.push(message);
    });
  });

  afterAll(async () => {
    subscriber?.disconnect();
    redis?.disconnect();
  });

  async function nextControl(type: IRealtimeControlMessage["type"]) {
    const deadline = Date.now() + 2_000;
    for (;;) {
      const index = control.findIndex((m) => m.type === type);
      if (index >= 0) return control.splice(index, 1)[0];
      if (Date.now() > deadline) throw new Error(`No ${type} message`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it("publishes batches with per-room results and per-caller dedupe", async () => {
    const message = {
      room: "doc:1",
      event: "server.saved",
      data: { v: 1 },
      id: "save-1",
    };
    const { results } = await call(publishRealtimeEndpoint, publisher, {
      projectId: projectA,
      messages: [
        message,
        { toUsers: ["alice", "bob"], event: "server.notify", data: 1 },
        { room: "doc:2", event: "big", data: "x".repeat(200) },
        { room: "other:1", event: "x" },
      ],
    });
    expect(results.map((r) => [r.room, r.status])).toEqual([
      ["doc:1", "published"],
      ["user:alice", "published"],
      ["user:bob", "published"],
      ["doc:2", "error"],
      ["other:1", "error"],
    ]);

    const retried = await call(publishRealtimeEndpoint, publisher, {
      projectId: projectA,
      messages: [message],
    });
    expect(retried.results[0]).toEqual({ ...results[0], status: "duplicate" });

    // The same id from another caller is a separate message.
    const other = await call(publishRealtimeEndpoint, otherPublisher, {
      projectId: projectA,
      messages: [message],
    });
    expect(other.results[0]).toMatchObject({ status: "published" });
    expect(Number((other.results[0] as { seq: string }).seq)).toBe(
      Number((results[0] as { seq: string }).seq) + 1,
    );

    for (const body of [
      { projectId: projectA, messages: [] },
      {
        projectId: projectA,
        messages: [{ room: "doc:1", toUsers: ["a"], event: "x" }],
      },
      {
        projectId: projectA,
        messages: [{ room: "doc:1", event: "bad event" }],
      },
      {
        projectId: projectA,
        messages: Array.from({ length: 101 }, () => ({
          room: "doc:1",
          event: "x",
        })),
      },
    ]) {
      expect(
        await outcome(call(publishRealtimeEndpoint, publisher, body)),
      ).toBe("invalid");
    }
  });

  it("lists active rooms with paging and pattern filters", async () => {
    const node = new RealtimeMembershipRegistry(
      redis,
      keys,
      `n_${uuidv7()}`,
      30_000,
    );
    await node.register();
    for (const [room, connectionId] of [
      ["doc:a", "c1"],
      ["doc:a", "c2"],
      ["doc:b", "c3"],
      ["chat:x", "c4"],
    ]) {
      await node.join({ projectId: projectA, room, connectionId });
    }

    try {
      const all = await call(getRealtimeRoomsEndpoint, reader, {
        projectId: projectA,
      });
      expect(all.rooms).toEqual(
        expect.arrayContaining([
          { room: "doc:a", connections: 2 },
          { room: "doc:b", connections: 1 },
          { room: "chat:x", connections: 1 },
        ]),
      );
      expect(all.cursor).toBeNull();

      const docs = await call(getRealtimeRoomsEndpoint, reader, {
        projectId: projectA,
        pattern: "doc:*",
      });
      expect(docs.rooms.map((r) => r.room).sort()).toEqual(["doc:a", "doc:b"]);

      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await call(getRealtimeRoomsEndpoint, reader, {
          projectId: projectA,
          limit: 1,
          cursor,
        });
        seen.push(...page.rooms.map((r) => r.room));
        cursor = page.cursor ?? undefined;
      } while (cursor);
      expect(seen.sort()).toEqual(["chat:x", "doc:a", "doc:b"]);
    } finally {
      await node.release();
    }

    expect(
      (await call(getRealtimeRoomsEndpoint, reader, { projectId: projectA }))
        .rooms,
    ).toEqual([]);
  });

  it("broadcasts kicks to every node", async () => {
    await call(kickRealtimeEndpoint, kicker, {
      projectId: projectA,
      sub: "carol",
      room: "doc:1",
    });
    expect(await nextControl("kick")).toEqual({
      type: "kick",
      projectId: projectA,
      sub: "carol",
      room: "doc:1",
      code: 4500,
      reason: "kicked",
    });

    for (const body of [
      { projectId: projectA },
      { projectId: projectA, sub: "carol", code: 4001 },
      { projectId: projectA, sub: "carol", code: 5000 },
      { projectId: projectA, roomPattern: "doc:**" },
    ]) {
      expect(await outcome(call(kickRealtimeEndpoint, kicker, body))).toBe(
        "invalid",
      );
    }
  });

  it("stores revocations and broadcasts them", async () => {
    await call(revokeRealtimeEndpoint, kicker, {
      projectId: projectA,
      sub: "dave",
      roomPattern: "doc:*",
    });
    expect(await nextControl("revocation")).toMatchObject({
      projectId: projectA,
      sub: "dave",
      roomPattern: "doc:*",
    });
    const check = (projectId: string) =>
      new RealtimeRevocations(redis, keys).check({
        projectId,
        sub: "dave",
        jti: uuidv7(),
        iat: Math.floor(Date.now() / 1000) - 1,
      });
    expect(await check(projectA)).toEqual({
      connection: false,
      roomPatterns: ["doc:*"],
    });
    expect(await check(projectB)).toEqual({
      connection: false,
      roomPatterns: [],
    });

    expect(
      await outcome(
        call(revokeRealtimeEndpoint, kicker, {
          projectId: projectA,
          roomPattern: "doc:*",
        }),
      ),
    ).toBe("invalid");
  });

  it("requires the matching permission on the target project", async () => {
    const publish = {
      projectId: projectA,
      messages: [{ room: "doc:1", event: "x" }],
    };
    const cases = [
      [publishRealtimeEndpoint, publish, [reader, kicker]],
      [getRealtimeRoomsEndpoint, { projectId: projectA }, [publisher, kicker]],
      [
        kickRealtimeEndpoint,
        { projectId: projectA, sub: "x" },
        [publisher, reader],
      ],
      [
        revokeRealtimeEndpoint,
        { projectId: projectA, sub: "x" },
        [publisher, reader],
      ],
    ] as const;
    for (const [endpoint, body, denied] of cases) {
      for (const token of denied) {
        expect(await outcome(call(endpoint as never, token, body))).toBe(403);
      }
      // Tokens are granted on project A only.
      const allowed = [publisher, reader, kicker].find(
        (t) => !(denied as readonly IClientToken[]).includes(t),
      )!;
      expect(
        await outcome(
          call(endpoint as never, allowed, { ...body, projectId: projectB }),
        ),
      ).toBe(403);
    }
  });
});
