import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeCloseCodes } from "fimidx-core/definitions/realtime";
import { revokeRealtimeAccess } from "fimidx-core/serverHelpers/realtime/revokeRealtimeAccess";
import { makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import {
  connect,
  connectAuthed,
  httpGet,
  seedTenant,
  startTestNode,
  type TestNode,
} from "./helpers.js";

describe("realtime node: upgrade and first-frame auth", () => {
  let node: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    node = await startTestNode({
      authTimeoutMs: 300,
      limits: {
        ...(await import("../config.js")).getRealtimeNodeConfig().limits,
        maxUnauthenticatedPerIp: 5,
        upgradesPerIpPer10s: 1_000,
      },
    });
  });

  afterAll(async () => {
    await node?.close();
    await redis?.close();
  });

  it("serves health and metrics on the admin port", async () => {
    expect(await httpGet(`${node.adminUrl}/livez`)).toEqual({ status: 200, body: "ok" });
    expect(await httpGet(`${node.adminUrl}/readyz`)).toEqual({ status: 200, body: "ready" });
    const metrics = await httpGet(`${node.adminUrl}/metrics`);
    expect(metrics.status).toBe(200);
    expect(metrics.body).toContain("realtime_connections ");
    expect(metrics.body).toContain("realtime_event_loop_lag_seconds");
  });

  it("requires the v1 subprotocol and WebSocket upgrades", async () => {
    await expect(connect(node.url, { protocols: ["other"] })).rejects.toMatchObject({
      statusCode: 400,
    });
    const res = await fetch(node.url.replace("ws:", "http:"));
    expect(res.status).toBe(426);
  });

  it("authenticates with the first frame", async () => {
    const tenant = await seedTenant({ redis });
    const { client, authenticated } = await connectAuthed(node.url, tenant.token());
    expect(authenticated.connectionId).toMatch(/^c_/);
    expect(authenticated.expiresAt).toBeGreaterThan(Date.now());
    client.close();
  });

  it("closes when the first frame is not auth, is binary or is oversized", async () => {
    const notAuth = await connect(node.url);
    notAuth.send({ op: "join", id: "j", room: "doc:1" });
    expect((await notAuth.closed).code).toBe(kRealtimeCloseCodes.protocolError);

    const binary = await connect(node.url);
    binary.ws.send(Buffer.from([1, 0, 1]));
    expect((await binary.closed).code).toBe(kRealtimeCloseCodes.protocolError);

    const garbage = await connect(node.url);
    garbage.send("{not json");
    expect((await garbage.closed).code).toBe(kRealtimeCloseCodes.protocolError);

    const big = await connect(node.url);
    big.send({ op: "auth", token: "x".repeat(17 * 1024) });
    expect((await big.closed).code).toBe(kRealtimeCloseCodes.payloadTooLarge);
  });

  it("closes sockets that don't authenticate in time", async () => {
    const client = await connect(node.url);
    expect((await client.closed).code).toBe(kRealtimeCloseCodes.authTimeout);
  });

  it("rejects bad tokens with terminal codes", async () => {
    const tenant = await seedTenant({ redis });
    const now = Math.floor(Date.now() / 1000);
    const cases: [string, number][] = [
      ["garbage", kRealtimeCloseCodes.invalidToken],
      [tenant.token({ aud: "other" }), kRealtimeCloseCodes.invalidToken],
      [
        tenant.token({ iat: now - 900, exp: now - 60 }),
        kRealtimeCloseCodes.tokenExpired,
      ],
    ];
    for (const [token, code] of cases) {
      const client = await connect(node.url);
      client.send({ op: "auth", token });
      expect((await client.closed).code).toBe(code);
    }

    const claims = tenant.claims({ iat: now - 5 });
    await revokeRealtimeAccess({ projectId: tenant.project.projectId, sub: claims.sub }, redis);
    const revoked = await connect(node.url);
    revoked.send({ op: "auth", token: tenant.token({ sub: claims.sub, iat: now - 5 }) });
    expect((await revoked.closed).code).toBe(kRealtimeCloseCodes.forbidden);
  });

  it("enforces project origins after auth", async () => {
    const tenant = await seedTenant({
      redis,
      allowedOrigins: ["https://app.example.com"],
      allowNoOrigin: false,
    });

    const ok = await connectAuthed(node.url, tenant.token(), {
      origin: "https://app.example.com",
    });
    ok.client.close();

    for (const origin of ["https://evil.example.com", undefined]) {
      const client = await connect(node.url, { origin });
      client.send({ op: "auth", token: tenant.token() });
      expect((await client.closed).code).toBe(kRealtimeCloseCodes.forbidden);
    }
  });

  it("prechecks origins on upgrade when the project is named", async () => {
    const tenant = await seedTenant({
      redis,
      allowedOrigins: ["https://app.example.com"],
      allowNoOrigin: false,
    });
    await expect(
      connect(node.url, {
        origin: "https://evil.example.com",
        query: { pid: tenant.project.projectId },
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    const ok = await connect(node.url, {
      origin: "https://app.example.com",
      query: { pid: tenant.project.projectId },
    });
    ok.close();
  });

  it("bounds unauthenticated sockets per IP", async () => {
    const clients = [];
    for (let i = 0; i < 5; i++) clients.push(await connect(node.url));
    await expect(connect(node.url)).rejects.toMatchObject({ statusCode: 429 });
    for (const client of clients) client.close();
    await Promise.all(clients.map((c) => c.closed));
    await expect.poll(() => node.node.stats().unauthenticated).toBe(0);
    (await connect(node.url)).close();
  });

  it("rejects a second auth frame", async () => {
    const tenant = await seedTenant({ redis });
    const { client } = await connectAuthed(node.url, tenant.token());
    client.send({ op: "auth", token: tenant.token() });
    expect((await client.closed).code).toBe(kRealtimeCloseCodes.protocolError);
  });

  it("counts auth outcomes without identifiers in labels", async () => {
    const metrics = await httpGet(`${node.adminUrl}/metrics`);
    expect(metrics.body).toMatch(/realtime_auth_failures_total\{reason="invalid_token"\} \d+/);
    expect(metrics.body).not.toMatch(/project|rt_project_/);
  });
});
