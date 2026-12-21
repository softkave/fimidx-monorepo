import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeCloseCodes } from "fimidx-core/definitions/realtime";
import { kObjTags } from "fimidx-core/definitions/obj";
import { publishToRoom } from "fimidx-core/realtime/publish";
import { publishRealtimeControl } from "fimidx-core/serverHelpers/realtime/realtimeRedis";
import { updateRealtimeKey } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { deleteRealtimeRule, getRealtimeRules } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
import { getRealtimeKeys } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { createDefaultStorage } from "fimidx-core/storage/config";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  connect,
  connectAuthed,
  join,
  seedTenant,
  startTestNode,
  type TestNode,
  type TestTenant,
} from "./helpers.js";

const grants = (rooms: string[]) =>
  rooms.map((room) => ({ room, ops: ["subscribe" as const, "publish" as const] }));

describe("realtime renewal and live revocation", () => {
  let a: TestNode;
  let b: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  const storage = createDefaultStorage();

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    const config = {
      tokenExpiryGraceMs: 0,
      grantRecheckIntervalMs: 250,
      policyCacheTtlMs: 200,
    };
    [a, b] = await Promise.all([startTestNode(config), startTestNode(config)]);
  });

  afterAll(async () => {
    await Promise.all([a?.close(), b?.close()]);
    await redis?.close();
  });

  async function tenant(): Promise<TestTenant> {
    return seedTenant({
      redis,
      rules: [
        { pattern: "doc:*", clientPublish: true },
        { pattern: "secret:*" },
      ],
    });
  }

  it("closes with 4001 when the token expires", async () => {
    const t = await tenant();
    const now = Math.floor(Date.now() / 1000);
    const { client } = await connectAuthed(a.url, t.token({ iat: now, exp: now + 1 }));
    const closed = await client.closed;
    expect(closed.code).toBe(kRealtimeCloseCodes.tokenExpired);
  });

  it("refresh extends the connection without reconnecting", async () => {
    const t = await tenant();
    const sub = "user_refresh";
    const now = Math.floor(Date.now() / 1000);
    const { client, authenticated } = await connectAuthed(
      a.url,
      t.token({ sub, iat: now, exp: now + 2, grants: grants(["doc:*"]) })
    );
    await join(client, "doc:1");
    client.send({
      op: "auth.refresh",
      id: "r1",
      token: t.token({ sub, iat: now, exp: now + 600, grants: grants(["doc:*"]) }),
    });
    const refreshed = await client.waitFor("authenticated", (f) => f.id === "r1");
    expect(refreshed.connectionId).toBe(authenticated.connectionId);
    expect(refreshed.expiresAt).toBe((now + 600) * 1000);

    // Still open and in the room after the original expiry.
    await new Promise((r) => setTimeout(r, 2_500));
    await publishToRoom(redis, {
      projectId: t.project.projectId,
      room: "doc:1",
      event: "still-here",
      data: 1,
      from: { server: true },
    });
    await client.waitFor("message", (m) => m.event === "still-here");
    client.close();
  });

  it("removes memberships a refreshed token no longer grants, before acking", async () => {
    const t = await tenant();
    const sub = "user_reduce";
    const { client } = await connectAuthed(a.url, t.token({ sub, grants: grants(["doc:*"]) }));
    await join(client, "doc:keep");
    await join(client, "doc:drop");

    client.send({ op: "auth.refresh", id: "r1", token: t.token({ sub, grants: grants(["doc:keep"]) }) });
    const ack = await client.waitFor("authenticated", (f) => f.id === "r1");
    const left = client.frames.find((f) => f.op === "left");
    expect(left).toMatchObject({ room: "doc:drop", code: 4403, reason: "no_grant" });
    // `left` arrived before the refresh ack.
    expect(ack).toBeDefined();

    await publishToRoom(redis, { projectId: t.project.projectId, room: "doc:drop", event: "gone", data: 1, from: { server: true } });
    await publishToRoom(redis, { projectId: t.project.projectId, room: "doc:keep", event: "kept", data: 1, from: { server: true } });
    await client.waitFor("message", (m) => m.event === "kept");
    expect(client.frames.some((f) => f.op === "message" && f.event === "gone")).toBe(false);

    // Rejoining with the reduced token is denied.
    client.send({ op: "join", id: "j", room: "doc:drop" });
    expect(await client.waitFor("error", (f) => f.id === "j")).toMatchObject({ code: "forbidden" });
    client.close();
  });

  it("closes when refresh changes the subject or project", async () => {
    const t = await tenant();
    const other = await tenant();
    const sub = "user_identity";

    const c1 = (await connectAuthed(a.url, t.token({ sub }))).client;
    c1.send({ op: "auth.refresh", id: "r", token: t.token({ sub: "someone-else" }) });
    expect((await c1.closed).code).toBe(kRealtimeCloseCodes.forbidden);

    const c2 = (await connectAuthed(a.url, t.token({ sub }))).client;
    c2.send({ op: "auth.refresh", id: "r", token: other.token({ sub }) });
    expect((await c2.closed).code).toBe(kRealtimeCloseCodes.forbidden);
  });

  it("keeps the connection when a refresh token is invalid", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(a.url, t.token());
    client.send({ op: "auth.refresh", id: "r", token: "nope" });
    expect(await client.waitFor("error", (f) => f.id === "r")).toMatchObject({
      code: "invalid_token",
      retryable: false,
    });
    await join(client, "doc:ok");
    client.close();
  });

  it("closes revoked subjects on every node and scopes room revocations", async () => {
    const t = await tenant();
    const sub = "user_revoked";
    const iat = Math.floor(Date.now() / 1000) - 2;
    const token = t.token({ sub, iat, grants: grants(["doc:*"]) });
    const onA = (await connectAuthed(a.url, token)).client;
    const onB = (await connectAuthed(b.url, token)).client;
    await join(onA, "doc:1");
    await join(onA, "doc:2");
    await join(onB, "doc:1");

    await revokeRealtimeAccess(
      { projectId: t.project.projectId, sub, roomPattern: "doc:2" },
      redis
    );
    expect(await onA.waitFor("left")).toMatchObject({ room: "doc:2", code: 4403, reason: "revoked" });

    await revokeRealtimeAccess({ projectId: t.project.projectId, sub }, redis);
    expect((await onA.closed).code).toBe(kRealtimeCloseCodes.forbidden);
    expect((await onB.closed).code).toBe(kRealtimeCloseCodes.forbidden);

    // Reconnecting with the same (stale) token is rejected.
    const again = await connect(a.url);
    again.send({ op: "auth", token });
    expect((await again.closed).code).toBe(kRealtimeCloseCodes.forbidden);
  });

  it("closes connections when their key is disabled", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(b.url, t.token());
    const [key] = await getRealtimeKeys({ projectId: t.project.projectId, storage });
    await updateRealtimeKey({
      projectId: t.project.projectId,
      keyId: key.id,
      args: { status: "disabled" },
      by: t.project.by,
      byType: t.project.byType,
      storage,
      redis,
    });
    expect((await client.closed).code).toBe(kRealtimeCloseCodes.invalidToken);
  });

  it("removes memberships when the rule is deleted", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(a.url, t.token({ grants: grants(["doc:*", "secret:*"]) }));
    await join(client, "secret:1");
    const rules = await getRealtimeRules({ projectId: t.project.projectId, storage });
    const secret = rules.find((r) => r.pattern === "secret:*")!;
    await deleteRealtimeRule({
      projectId: t.project.projectId,
      ruleId: secret.id,
      by: t.project.by,
      byType: t.project.byType,
      storage,
      redis,
    });
    expect(await client.waitFor("left")).toMatchObject({ room: "secret:1", reason: "no_rule" });
    client.close();
  });

  it("applies key changes even when the invalidation broadcast is missed", async () => {
    const t = await tenant();
    const { client } = await connectAuthed(a.url, t.token());
    // Disable directly in storage: no control message is published.
    await storage.update({
      query: { metaQuery: { projectId: { eq: t.project.projectId } } },
      tag: kObjTags.realtimeKey,
      update: { status: "disabled" },
      updateWay: "shallowMerge",
      by: "test",
      byType: "test",
      shouldIndex: false,
    });
    const closed = await client.closed;
    expect(closed.code).toBe(kRealtimeCloseCodes.invalidToken);
  });

  it("kicks by room or connection and intersects filters", async () => {
    const t = await tenant();
    const x = await connectAuthed(a.url, t.token({ sub: "x" }));
    const y = await connectAuthed(b.url, t.token({ sub: "y" }));
    await join(x.client, "doc:k");
    await join(y.client, "doc:k");

    await publishRealtimeControl(redis, {
      type: "kick",
      projectId: t.project.projectId,
      room: "doc:k",
      sub: "x",
      code: 4500,
      reason: "moderated",
    });
    expect(await x.client.waitFor("left")).toMatchObject({ room: "doc:k", code: 4500, reason: "moderated" });
    await new Promise((r) => setTimeout(r, 100));
    expect(y.client.frames.some((f) => f.op === "left")).toBe(false);

    await publishRealtimeControl(redis, {
      type: "kick",
      projectId: t.project.projectId,
      connectionId: y.authenticated.connectionId,
      code: 4501,
      reason: "bye",
    });
    expect(await y.client.closed).toEqual({ code: 4501, reason: "bye" });
    x.client.close();
  });
});
