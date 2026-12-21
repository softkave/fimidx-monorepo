import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import {
  createRedisClient,
  waitForRedisReady,
} from "fimidx-core/db/fimidx.redis";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { readRealtimeHistory } from "fimidx-core/realtime/history";
import { setRealtimePresence } from "fimidx-core/realtime/presence";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import { getRealtimeAuditEvents } from "fimidx-core/serverHelpers/realtime/realtimeAudit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFimidxMcpServer } from "../../../../serverHelpers/mcp/tools";
import { addRealtimeRuleEndpoint } from "../addRealtimeRuleEndpoint";
import { deleteRealtimeSubjectEventsEndpoint } from "../deleteRealtimeSubjectEventsEndpoint";
import { getRealtimeHistoryEndpoint } from "../getRealtimeHistoryEndpoint";
import { getRealtimePresenceEndpoint } from "../getRealtimePresenceEndpoint";
import { publishRealtimeEndpoint } from "../publishRealtimeEndpoint";
import {
  call,
  outcome,
  seedRealtimeTestOrg,
  testBy,
} from "./realtimeEndpointTestUtils";

type ToolResult = {
  content: { type: string; text: string }[];
  isError?: boolean;
};

describe("realtime presence and history reads", () => {
  const keys = new RealtimeRedisKeys(getRedisConfig().keyPrefix);
  const history = { maxLength: 3, retentionSec: 3_600 };
  const clients: Client[] = [];
  let projectA: string;
  let projectB: string;
  let reader: IClientToken;
  let configurer: IClientToken;
  let publisher: IClientToken;
  let kicker: IClientToken;
  let readerB: IClientToken;
  let configurerB: IClientToken;
  let redis: ReturnType<typeof createRedisClient>;

  beforeAll(async () => {
    const org = await seedRealtimeTestOrg();
    ({ projectA, projectB } = org);
    const { realtime } = kFimidxPermissions;
    configurer = await org.token([realtime.configure]);
    reader = await org.token([realtime.read]);
    publisher = await org.token([realtime.publish]);
    kicker = await org.token([realtime.kick]);
    readerB = await org.token([realtime.read], projectB);
    configurerB = await org.token([realtime.configure], projectB);
    for (const [token, projectId] of [
      [configurer, projectA],
      [configurerB, projectB],
    ] as const) {
      await call(addRealtimeRuleEndpoint, token, {
        projectId,
        pattern: "hist:*",
        presence: true,
        history,
      });
      await call(addRealtimeRuleEndpoint, token, {
        projectId,
        pattern: "plain:*",
      });
    }
    redis = createRedisClient({ name: "realtime-reads-test" });
    await waitForRedisReady(redis);
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close()));
    redis?.disconnect();
  });

  async function tool(
    clientToken: IClientToken,
    name: string,
    args: Record<string, unknown>,
  ) {
    const server = createFimidxMcpServer({ clientToken, userId: testBy });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "realtime-reads-test", version: "1.0.0" });
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    clients.push(client);
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as ToolResult;
    return {
      isError: Boolean(result.isError),
      json: () => JSON.parse(result.content[0]?.text ?? "null"),
    };
  }

  const clientPublish = (
    projectId: string,
    room: string,
    sub: string,
    n: number,
  ) => {
    const ctx = { redis, keys };
    return (async () => {
      for (let i = 1; i <= n; i++) {
        await publishToRoom(ctx, {
          projectId,
          room,
          event: "note",
          data: { sub, i },
          from: { sub, connectionId: `c_${sub}` },
          history,
        });
      }
    })();
  };

  const auditOf = async (projectId: string, action: string) =>
    (await getRealtimeAuditEvents({ projectId, limit: 100 })).filter(
      (event) => event.action === action,
    );

  it("reads presence over REST and MCP, one member per user", async () => {
    const room = "hist:presence";
    const ctx = { redis, keys };
    await setRealtimePresence(ctx, {
      projectId: projectA,
      room,
      connectionId: "c1",
      sub: "alice",
      info: { name: "Alice" },
      state: { typing: true },
    });
    await setRealtimePresence(ctx, {
      projectId: projectA,
      room,
      connectionId: "c2",
      sub: "alice",
    });
    await setRealtimePresence(ctx, {
      projectId: projectA,
      room,
      connectionId: "c3",
      sub: "bob",
    });
    // Same room name in another project isn't visible.
    await setRealtimePresence(ctx, {
      projectId: projectB,
      room,
      connectionId: "c4",
      sub: "mallory",
    });

    const rest = await call(getRealtimePresenceEndpoint, reader, {
      projectId: projectA,
      room,
    });
    expect(rest.members.map((m) => m.sub)).toEqual(["alice", "bob"]);
    expect(rest.members[0]).toMatchObject({
      sub: "alice",
      connectionIds: ["c1", "c2"],
      info: { name: "Alice" },
      state: { typing: true },
    });

    const viaMcp = await tool(reader, "realtime_get_presence", {
      projectId: projectA,
      room,
    });
    expect(viaMcp.isError).toBe(false);
    expect(viaMcp.json()).toEqual(JSON.parse(JSON.stringify(rest)));

    const b = await call(getRealtimePresenceEndpoint, readerB, {
      projectId: projectB,
      room,
    });
    expect(b.members.map((m) => m.sub)).toEqual(["mallory"]);
  });

  it("rejects presence reads for rooms without a rule or presence", async () => {
    const read = (room: string) =>
      outcome(
        call(getRealtimePresenceEndpoint, reader, { projectId: projectA, room }),
      );
    expect(await read("plain:1")).toBe(400);
    expect(await read("nomatch:1")).toBe(404);
    expect(await read("bad room")).toBe("invalid");
    expect(
      (await tool(reader, "realtime_get_presence", {
        projectId: projectA,
        room: "plain:1",
      })).isError,
    ).toBe(true);
  });

  it("reads history newest page first and pages back, capped by the rule", async () => {
    const room = "hist:log";
    await clientPublish(projectA, room, "alice", 2);
    const { results } = await call(publishRealtimeEndpoint, publisher, {
      projectId: projectA,
      messages: [
        { room, event: "server.a", data: 1 },
        { room, event: "server.b", data: 2 },
      ],
    });
    expect(results.map((r) => r.status)).toEqual(["published", "published"]);

    // The rule retains 3 of 4, and caps a page at 3 even when asked for more.
    const latest = await call(getRealtimeHistoryEndpoint, reader, {
      projectId: projectA,
      room,
      limit: 500,
    });
    expect(latest.items.map((i) => i.seq)).toEqual(["2", "3", "4"]);
    expect(latest.items.map((i) => i.event)).toEqual([
      "note",
      "server.a",
      "server.b",
    ]);
    expect(latest.items[0].from).toMatchObject({ sub: "alice" });
    expect(latest.items[1].from).toEqual({ server: true });
    expect(latest).toMatchObject({ gap: false, headSeq: "4" });
    expect(latest.epoch).toEqual(expect.any(String));

    const page = await call(getRealtimeHistoryEndpoint, reader, {
      projectId: projectA,
      room,
      limit: 1,
      before: "4",
    });
    expect(page.items.map((i) => i.seq)).toEqual(["3"]);
    expect(page.hasMore).toBe(true);

    const viaMcp = await tool(reader, "realtime_get_history", {
      projectId: projectA,
      room,
      limit: 1,
      before: "4",
    });
    expect(viaMcp.json()).toEqual(JSON.parse(JSON.stringify(page)));
  });

  it("rejects history reads for rooms without a rule or history", async () => {
    const read = (room: string, body: object = {}) =>
      outcome(
        call(getRealtimeHistoryEndpoint, reader, {
          projectId: projectA,
          room,
          ...body,
        }),
      );
    expect(await read("plain:1")).toBe(400);
    expect(await read("nomatch:1")).toBe(404);
    expect(await read("hist:log", { limit: 0 })).toBe("invalid");
    expect(await read("hist:log", { before: "abc" })).toBe("invalid");
  });

  it("erases a user's events and audits it", async () => {
    const room = "hist:erase";
    await clientPublish(projectA, room, "alice", 1);
    await clientPublish(projectA, room, "bob", 1);
    await clientPublish(projectA, room, "alice", 1);
    // Another project's events from the same subject stay.
    await clientPublish(projectB, room, "alice", 1);

    const result = await call(deleteRealtimeSubjectEventsEndpoint, configurer, {
      projectId: projectA,
      sub: "alice",
    });
    // Two here, plus alice's retained event in hist:log from the earlier test.
    expect(result).toEqual({ deleted: 3 });

    const page = await call(getRealtimeHistoryEndpoint, reader, {
      projectId: projectA,
      room,
    });
    expect(
      page.items.map((i) => (i.from as { sub?: string }).sub),
    ).toEqual(["bob"]);
    expect(page.gap).toBe(true);

    const other = await readRealtimeHistory(
      { redis, keys },
      { projectId: projectB, room, limit: 10, retentionMs: 3_600_000 },
    );
    expect(other.items).toHaveLength(1);

    // MCP repeats it; nothing is left to remove.
    const viaMcp = await tool(configurer, "realtime_delete_subject_events", {
      projectId: projectA,
      sub: "alice",
    });
    expect(viaMcp.json()).toEqual({ deleted: 0 });

    const events = await auditOf(projectA, "delete_subject_events");
    expect(events).toHaveLength(2);
    expect(events.find((e) => e.via === "api")).toMatchObject({
      outcome: "ok",
      clientTokenId: configurer.id,
      details: { sub: "alice", result: { deleted: 3 } },
    });
    expect(events.find((e) => e.via === "mcp")).toMatchObject({
      outcome: "ok",
      details: { sub: "alice", result: { deleted: 0 } },
    });
  });

  it("enforces permissions and project boundaries without side effects", async () => {
    const room = "hist:perm";
    await clientPublish(projectA, room, "carol", 1);
    const auditBefore = await getRealtimeAuditEvents({
      projectId: projectA,
      limit: 100,
    });

    const deniedReads = [
      [publisher, projectA],
      [kicker, projectA],
      [configurer, projectA], // configure doesn't imply read
      [reader, projectB],
      [readerB, projectA],
    ] as const;
    for (const [token, projectId] of deniedReads) {
      for (const endpoint of [
        getRealtimePresenceEndpoint,
        getRealtimeHistoryEndpoint,
      ]) {
        expect(
          await outcome(call(endpoint as never, token, { projectId, room })),
        ).toBe(403);
      }
      for (const name of ["realtime_get_presence", "realtime_get_history"]) {
        expect(
          (await tool(token, name, { projectId, room })).isError,
          `${name} ${projectId}`,
        ).toBe(true);
      }
    }

    const deniedDeletes = [
      [reader, projectA],
      [publisher, projectA],
      [kicker, projectA],
      [configurer, projectB],
      [configurerB, projectA],
    ] as const;
    for (const [token, projectId] of deniedDeletes) {
      expect(
        await outcome(
          call(deleteRealtimeSubjectEventsEndpoint, token, {
            projectId,
            sub: "carol",
          }),
        ),
      ).toBe(403);
      expect(
        (
          await tool(token, "realtime_delete_subject_events", {
            projectId,
            sub: "carol",
          })
        ).isError,
      ).toBe(true);
    }

    // Nothing was erased or audited.
    const page = await call(getRealtimeHistoryEndpoint, reader, {
      projectId: projectA,
      room,
    });
    expect(page.items).toHaveLength(1);
    expect(await getRealtimeAuditEvents({ projectId: projectA, limit: 100 }))
      .toHaveLength(auditBefore.length);
    expect(
      await outcome(
        call(deleteRealtimeSubjectEventsEndpoint, configurer, {
          projectId: projectA,
          sub: "",
        }),
      ),
    ).toBe("invalid");
  });
});
