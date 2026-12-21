import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import {
  createRedisClient,
  waitForRedisReady,
} from "fimidx-core/db/fimidx.redis";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kByTypes } from "fimidx-core/definitions/other";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import {
  decodeControlMessage,
  type IRealtimeControlMessage,
} from "fimidx-core/realtime/control";
import { RealtimeMembershipRegistry } from "fimidx-core/realtime/membership";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import {
  auditRealtimeAction,
  getRealtimeAuditEvents,
} from "fimidx-core/serverHelpers/realtime/realtimeAudit";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addRealtimeRuleEndpoint } from "../../../endpoints/external/realtime/addRealtimeRuleEndpoint";
import { kickRealtimeEndpoint } from "../../../endpoints/external/realtime/kickRealtimeEndpoint";
import { publishRealtimeEndpoint } from "../../../endpoints/external/realtime/publishRealtimeEndpoint";
import { revokeRealtimeEndpoint } from "../../../endpoints/external/realtime/revokeRealtimeEndpoint";
import {
  call,
  seedRealtimeTestOrg,
  testBy,
} from "../../../endpoints/external/realtime/__tests__/realtimeEndpointTestUtils";
import { createFimidxMcpServer } from "../tools";

type ToolResult = {
  content: { type: string; text: string }[];
  isError?: boolean;
};

describe("realtime MCP tools", () => {
  const keys = new RealtimeRedisKeys(getRedisConfig().keyPrefix);
  const clients: Client[] = [];
  const control: IRealtimeControlMessage[] = [];
  let projectA: string;
  let projectB: string;
  let publisher: IClientToken;
  let reader: IClientToken;
  let kicker: IClientToken;
  let redis: ReturnType<typeof createRedisClient>;
  let subscriber: ReturnType<typeof createRedisClient>;

  async function connect(clientToken: IClientToken) {
    const server = createFimidxMcpServer({ clientToken, userId: testBy });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "realtime-mcp-test", version: "1.0.0" });
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    clients.push(client);
    return client;
  }

  async function callTool(
    clientToken: IClientToken,
    name: string,
    args: Record<string, unknown>,
  ) {
    const client = await connect(clientToken);
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as ToolResult;
    return {
      isError: Boolean(result.isError),
      text: result.content[0]?.text ?? "",
      json: () => JSON.parse(result.content[0]?.text ?? "null"),
    };
  }

  async function nextControl(type: IRealtimeControlMessage["type"]) {
    const deadline = Date.now() + 2_000;
    for (;;) {
      const index = control.findIndex((m) => m.type === type);
      if (index >= 0) return control.splice(index, 1)[0];
      if (Date.now() > deadline) throw new Error(`No ${type} message`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  beforeAll(async () => {
    const org = await seedRealtimeTestOrg();
    ({ projectA, projectB } = org);
    const { realtime } = kFimidxPermissions;
    const configurer = await org.token([realtime.configure]);
    publisher = await org.token([realtime.publish]);
    reader = await org.token([realtime.read]);
    kicker = await org.token([realtime.kick]);
    await call(addRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      pattern: "doc:*",
      maxPayloadBytes: 128,
    });

    redis = createRedisClient({ name: "realtime-mcp-test" });
    subscriber = createRedisClient({
      name: "realtime-mcp-sub",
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
    await Promise.all(clients.map((client) => client.close()));
    subscriber?.disconnect();
    redis?.disconnect();
  });

  const auditOf = async (projectId: string, action: string) =>
    (await getRealtimeAuditEvents({ projectId, limit: 100 })).filter(
      (event) => event.action === action,
    );

  it("lists the realtime tools with input schemas", async () => {
    const { tools } = await (await connect(reader)).listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of [
      "realtime_list_rooms",
      "realtime_publish",
      "realtime_kick",
    ]) {
      expect(byName.get(name)?.description).toBeTruthy();
    }
    expect(
      byName.get("realtime_publish")?.inputSchema.properties,
    ).toHaveProperty("messages");
    expect(byName.get("realtime_list_rooms")?.annotations?.readOnlyHint).toBe(
      true,
    );
  });

  it("publishes and records an audit event without payloads", async () => {
    const result = await callTool(publisher, "realtime_publish", {
      projectId: projectA,
      messages: [
        {
          room: "doc:1",
          event: "agent.note",
          data: { secret: "s3" },
          id: "m1",
        },
        { room: "other:1", event: "x" },
      ],
    });
    expect(result.isError).toBe(false);
    expect(
      result.json().results.map((r: { status: string }) => r.status),
    ).toEqual(["published", "error"]);

    // The same token over REST shares the dedupe scope.
    const rest = await call(publishRealtimeEndpoint, publisher, {
      projectId: projectA,
      messages: [
        {
          room: "doc:1",
          event: "agent.note",
          data: { secret: "s3" },
          id: "m1",
        },
      ],
    });
    expect(rest.results[0]).toMatchObject({ status: "duplicate" });

    const events = await auditOf(projectA, "publish");
    const mcpEvent = events.find((event) => event.via === "mcp");
    expect(mcpEvent).toMatchObject({
      projectId: projectA,
      via: "mcp",
      outcome: "ok",
      error: null,
      userId: testBy,
      clientTokenId: publisher.id,
      details: {
        messages: [
          { room: "doc:1", event: "agent.note", id: "m1" },
          { room: "other:1", event: "x" },
        ],
        result: { statuses: { published: 1, error: 1 } },
      },
    });
    expect(JSON.stringify(mcpEvent)).not.toContain("s3");
    expect(events.find((event) => event.via === "api")).toMatchObject({
      clientTokenId: publisher.id,
      outcome: "ok",
      details: { result: { statuses: { duplicate: 1 } } },
    });
  });

  it("lists rooms with connected clients", async () => {
    const node = new RealtimeMembershipRegistry(
      redis,
      keys,
      `n_${uuidv7()}`,
      30_000,
    );
    await node.register();
    await node.join({
      projectId: projectA,
      room: "doc:live",
      connectionId: "c1",
    });
    await node.join({
      projectId: projectA,
      room: "chat:1",
      connectionId: "c2",
    });
    try {
      const result = await callTool(reader, "realtime_list_rooms", {
        projectId: projectA,
        pattern: "doc:*",
      });
      expect(result.isError).toBe(false);
      expect(result.json()).toEqual({
        rooms: [{ room: "doc:live", connections: 1 }],
        cursor: null,
      });
    } finally {
      await node.release();
    }
  });

  it("kicks connections and records the filters", async () => {
    const result = await callTool(kicker, "realtime_kick", {
      projectId: projectA,
      sub: "mallory",
      reason: "spam",
    });
    expect(result.isError).toBe(false);
    expect(await nextControl("kick")).toEqual({
      type: "kick",
      projectId: projectA,
      sub: "mallory",
      code: 4500,
      reason: "spam",
    });
    expect(await auditOf(projectA, "kick")).toEqual([
      expect.objectContaining({
        via: "mcp",
        outcome: "ok",
        clientTokenId: kicker.id,
        details: { sub: "mallory", code: 4500, reason: "spam" },
      }),
    ]);

    const invalid = await callTool(kicker, "realtime_kick", {
      projectId: projectA,
    });
    expect(invalid.isError).toBe(true);
    expect(await auditOf(projectA, "kick")).toHaveLength(1);
  });

  it("records REST kicks and revocations", async () => {
    await call(kickRealtimeEndpoint, kicker, {
      projectId: projectA,
      connectionId: "c9",
    });
    await nextControl("kick");
    await call(revokeRealtimeEndpoint, kicker, {
      projectId: projectA,
      sub: "eve",
      roomPattern: "doc:*",
    });
    await nextControl("revocation");

    expect(
      (await auditOf(projectA, "kick")).find((event) => event.via === "api"),
    ).toMatchObject({ details: { connectionId: "c9" }, outcome: "ok" });
    expect(await auditOf(projectA, "revoke")).toEqual([
      expect.objectContaining({
        via: "api",
        outcome: "ok",
        clientTokenId: kicker.id,
        details: { sub: "eve", roomPattern: "doc:*" },
      }),
    ]);
  });

  it("denies tools without the permission or outside the token's project", async () => {
    const before = await getRealtimeAuditEvents({ projectId: projectA });
    const denied = [
      [reader, "realtime_publish", projectA],
      [kicker, "realtime_publish", projectA],
      [publisher, "realtime_publish", projectB],
      [publisher, "realtime_list_rooms", projectA],
      [reader, "realtime_list_rooms", projectB],
      [publisher, "realtime_kick", projectA],
      [reader, "realtime_kick", projectA],
      [kicker, "realtime_kick", projectB],
    ] as const;
    for (const [token, tool, projectId] of denied) {
      const args =
        tool === "realtime_publish"
          ? { projectId, messages: [{ room: "doc:1", event: "x" }] }
          : tool === "realtime_kick"
            ? { projectId, sub: "x" }
            : { projectId };
      const result = await callTool(token, tool, args);
      expect(result.isError, `${tool} on ${projectId}`).toBe(true);
    }
    expect(await getRealtimeAuditEvents({ projectId: projectA })).toHaveLength(
      before.length,
    );
    expect(await getRealtimeAuditEvents({ projectId: projectB })).toEqual([]);
  });

  it("records failed actions and rethrows their error", async () => {
    const projectId = projectB;
    await expect(
      auditRealtimeAction({
        projectId,
        groupId: "g",
        actor: { by: testBy, byType: kByTypes.user, userId: testBy },
        action: "kick",
        via: "api",
        details: { sub: "x" },
        run: async () => {
          throw new Error("redis down");
        },
      }),
    ).rejects.toThrow("redis down");
    expect(await getRealtimeAuditEvents({ projectId })).toEqual([
      expect.objectContaining({
        action: "kick",
        outcome: "error",
        error: "redis down",
        userId: testBy,
        clientTokenId: null,
      }),
    ]);
  });
});
