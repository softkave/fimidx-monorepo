import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeCloseCodes } from "../../../definitions/realtime.js";
import {
  authorizeRoomOp,
  isOriginAllowedForKey,
} from "../../../realtime/authorize.js";
import { RealtimePolicyCache } from "../../../realtime/policyCache.js";
import {
  assertRefreshKeepsIdentity,
  RealtimeAuthError,
  signRealtimeToken,
  verifyRealtimeToken,
} from "../../../realtime/token.js";
import { createDefaultStorage } from "../../../storage/config.js";
import {
  makeRealtimeTestClaims,
  makeRealtimeTestKeyPair,
  makeRealtimeTestProject,
  makeRealtimeTestRedis,
  seedRealtimePolicy,
  signRealtimeTestToken,
} from "../../../vitest/realtime.js";
import { updateRealtimeKey } from "../realtimeKeys.js";
import { createStorageRealtimePolicyLoader } from "../realtimePolicyLoader.js";

describe("realtime connection token auth", () => {
  const storage = createDefaultStorage();
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let cache: RealtimePolicyCache;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    cache = new RealtimePolicyCache(createStorageRealtimePolicyLoader(storage));
  });

  afterAll(async () => {
    await redis.close();
  });

  const getActiveKey = (pid: string, kid: string) => cache.getActiveKey(pid, kid);

  async function setup() {
    const project = makeRealtimeTestProject();
    const seeded = await seedRealtimePolicy({ project, storage, redis });
    return { project, ...seeded };
  }

  async function expectAuthError(
    token: unknown,
    code: RealtimeAuthError["code"],
    nowMs?: number
  ) {
    const error = await verifyRealtimeToken({ token, getActiveKey, nowMs }).catch(
      (e) => e
    );
    expect(error).toBeInstanceOf(RealtimeAuthError);
    expect(error.code).toBe(code);
    expect(String(error.message)).not.toContain(String(token).slice(-20));
    return error as RealtimeAuthError;
  }

  it("accepts a valid token and returns verified claims", async () => {
    const { project, key, keyPair } = await setup();
    const claims = makeRealtimeTestClaims(project, {
      grants: [{ room: "doc:*", ops: ["subscribe"] }],
      info: { name: "Ada" },
    });
    const token = signRealtimeTestToken({ keyPair, kid: key.kid, claims });
    const verified = await verifyRealtimeToken({ token, getActiveKey });
    expect(verified.claims.sub).toBe(claims.sub);
    expect(verified.key.kid).toBe(key.kid);
    expect(verified.expiresAt).toBe(claims.exp * 1000);
  });

  it("rejects tokens signed by another key or another project's key", async () => {
    const a = await setup();
    const b = await setup();

    // Right kid, wrong private key.
    await expectAuthError(
      signRealtimeTestToken({
        keyPair: makeRealtimeTestKeyPair(),
        kid: a.key.kid,
        claims: makeRealtimeTestClaims(a.project),
      }),
      "invalid_token"
    );

    // Project B's key used for project A: kid isn't found in A.
    await expectAuthError(
      signRealtimeTestToken({
        keyPair: b.keyPair,
        kid: b.key.kid,
        claims: makeRealtimeTestClaims(a.project),
      }),
      "invalid_token"
    );
  });

  it("rejects tampered payloads and unsupported headers", async () => {
    const { project, key, keyPair } = await setup();
    const token = signRealtimeTestToken({
      keyPair,
      kid: key.kid,
      claims: makeRealtimeTestClaims(project),
    });
    const [header, payload, signature] = token.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    claims.grants = [{ room: "*", ops: ["publish"] }];
    const tampered = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
    await expectAuthError(tampered, "invalid_token");

    for (const alg of ["none", "HS256", "RS256", "ES256"]) {
      const badHeader = Buffer.from(
        JSON.stringify({ alg, kid: key.kid, typ: "JWT" })
      ).toString("base64url");
      await expectAuthError(`${badHeader}.${payload}.${signature}`, "invalid_token");
    }

    await expectAuthError(`${header}.${payload}.`, "invalid_token");
    await expectAuthError("not-a-token", "invalid_token");
    await expectAuthError(123, "invalid_token");
    await expectAuthError("a".repeat(20_000), "invalid_token");
  });

  it("validates issuer, audience, subject, token id and lifetime", async () => {
    const { project, key, keyPair } = await setup();
    const sign = (overrides: Parameters<typeof makeRealtimeTestClaims>[1]) =>
      signRealtimeTestToken({
        keyPair,
        kid: key.kid,
        claims: makeRealtimeTestClaims(project, overrides),
      });
    const now = Math.floor(Date.now() / 1000);

    await expectAuthError(sign({ iss: "someone-else" }), "invalid_token");
    await expectAuthError(sign({ aud: "other-service" }), "invalid_token");
    await expectAuthError(sign({ sub: "" }), "invalid_token");
    await expectAuthError(sign({ jti: "" }), "invalid_token");
    await expectAuthError(
      sign({ iat: now, exp: now + 15 * 60 + 1 }),
      "invalid_token"
    );
    await expectAuthError(sign({ iat: now, exp: now }), "invalid_token");
    await expectAuthError(
      sign({ iat: now + 120, exp: now + 300 }),
      "invalid_token"
    );
    await expectAuthError(
      sign({ grants: [{ room: "bad room!", ops: ["subscribe"] }] }),
      "invalid_token"
    );

    // Array audiences are accepted if they include ours.
    await verifyRealtimeToken({
      token: sign({ aud: ["x", "fimidx-realtime"] }),
      getActiveKey,
    });
    // Within skew both ways.
    await verifyRealtimeToken({
      token: sign({ iat: now + 20, exp: now + 300 }),
      getActiveKey,
    });
  });

  it("expires tokens with at most 30 seconds of skew", async () => {
    const { project, key, keyPair } = await setup();
    const iat = Math.floor(Date.now() / 1000) - 600;
    const token = signRealtimeTestToken({
      keyPair,
      kid: key.kid,
      claims: makeRealtimeTestClaims(project, { iat, exp: iat + 300 }),
    });
    const exp = (iat + 300) * 1000;
    await verifyRealtimeToken({ token, getActiveKey, nowMs: exp + 29_000 });
    const error = await expectAuthError(token, "token_expired", exp + 30_000);
    expect(error.closeCode).toBe(kRealtimeCloseCodes.tokenExpired);
  });

  it("rejects tokens from disabled keys once policy is invalidated", async () => {
    const { project, key, keyPair } = await setup();
    const token = signRealtimeTestToken({
      keyPair,
      kid: key.kid,
      claims: makeRealtimeTestClaims(project),
    });
    await verifyRealtimeToken({ token, getActiveKey });

    await updateRealtimeKey({
      ...project,
      keyId: key.id,
      args: { status: "disabled" },
      storage,
      redis,
    });
    cache.invalidate(project.projectId);
    await expectAuthError(token, "invalid_token");
  });

  it("supports two active keys for rotation", async () => {
    const { project, key, keyPair } = await setup();
    const next = makeRealtimeTestKeyPair();
    const { key: nextKey } = await seedRealtimePolicy({
      project,
      keyPair: next,
      storage,
      redis,
    });
    cache.invalidate(project.projectId);
    for (const [pair, kid] of [
      [keyPair, key.kid],
      [next, nextKey.kid],
    ] as const) {
      await verifyRealtimeToken({
        token: signRealtimeToken({
          privateKey: pair.privateKey,
          kid,
          claims: makeRealtimeTestClaims(project),
        }),
        getActiveKey,
      });
    }
  });

  it("reports policy outages as unavailable, not invalid", async () => {
    const { project, key, keyPair } = await setup();
    const token = signRealtimeTestToken({
      keyPair,
      kid: key.kid,
      claims: makeRealtimeTestClaims(project),
    });
    const error = await verifyRealtimeToken({
      token,
      getActiveKey: async () => {
        throw new Error("mongo down");
      },
    }).catch((e) => e);
    expect(error).toBeInstanceOf(RealtimeAuthError);
    expect(error.code).toBe("unavailable");
    expect(error.closeCode).toBe(kRealtimeCloseCodes.serviceRestart);
  });

  it("refresh must keep project and subject", () => {
    const project = makeRealtimeTestProject();
    const current = makeRealtimeTestClaims(project);
    expect(() =>
      assertRefreshKeepsIdentity(current, { ...current, jti: "new" })
    ).not.toThrow();
    expect(() =>
      assertRefreshKeepsIdentity(current, { ...current, sub: "other" })
    ).toThrow(RealtimeAuthError);
    expect(() =>
      assertRefreshKeepsIdentity(current, { ...current, pid: "other" })
    ).toThrow(RealtimeAuthError);
  });
});

describe("realtime room authorization", () => {
  const rule = (pattern: string, overrides: object = {}) => ({
    pattern,
    clientPublish: false,
    presence: false,
    history: null,
    maxMembers: null,
    maxPayloadBytes: 64 * 1024,
    publishRatePerSec: 20,
    webhookEvents: [],
    webhookUrl: null,
    allowedOrigins: null,
    yjsMode: "none" as const,
    broadcastOnly: false,
    ...overrides,
  });

  const rules = [
    rule("doc:*", { clientPublish: true, presence: true }),
    rule("doc:locked"),
    rule("feed:*:*", { history: { maxLength: 100, retentionSec: 3600 } }),
    rule("big:*", { presence: true, broadcastOnly: true }),
    rule("secure:*", { allowedOrigins: ["https://app.example.com"] }),
  ];

  it("requires both a rule and a grant", () => {
    const grants = [{ room: "doc:*", ops: ["subscribe" as const, "publish" as const] }];
    expect(
      authorizeRoomOp({ rules, grants, room: "doc:1", op: "publish" })
    ).toMatchObject({ ok: true });
    // Grant but no rule.
    expect(
      authorizeRoomOp({
        rules,
        grants: [{ room: "chat:*", ops: ["subscribe"] }],
        room: "chat:1",
        op: "subscribe",
      })
    ).toEqual({ ok: false, reason: "no_rule" });
    // Rule but no grant.
    expect(
      authorizeRoomOp({ rules, grants, room: "feed:a:b", op: "subscribe" })
    ).toEqual({ ok: false, reason: "no_grant" });
    // Grant for another op.
    expect(
      authorizeRoomOp({ rules, grants, room: "doc:1", op: "presence" })
    ).toEqual({ ok: false, reason: "no_grant" });
  });

  it("uses the most specific rule", () => {
    const grants = [{ room: "doc:*", ops: ["publish" as const] }];
    expect(
      authorizeRoomOp({ rules, grants, room: "doc:locked", op: "publish" })
    ).toEqual({ ok: false, reason: "op_disabled" });
  });

  it("checks that the rule enables the op", () => {
    const all = ["subscribe", "publish", "presence", "history"] as const;
    const grants = [{ room: "*:*:*", ops: [...all] }, { room: "*:*", ops: [...all] }];
    expect(
      authorizeRoomOp({ rules, grants, room: "feed:a:b", op: "history" }).ok
    ).toBe(true);
    expect(
      authorizeRoomOp({ rules, grants, room: "feed:a:b", op: "publish" })
    ).toEqual({ ok: false, reason: "op_disabled" });
    expect(
      authorizeRoomOp({ rules, grants, room: "big:1", op: "presence" })
    ).toEqual({ ok: false, reason: "op_disabled" });
    expect(
      authorizeRoomOp({ rules, grants, room: "doc:1", op: "history" })
    ).toEqual({ ok: false, reason: "op_disabled" });
  });

  it("rejects invalid rooms and wildcard room names", () => {
    const grants = [{ room: "doc:*", ops: ["subscribe" as const] }];
    for (const room of ["doc:*", "doc:", "", "doc::x", "doc:a b"]) {
      expect(
        authorizeRoomOp({ rules, grants, room, op: "subscribe" })
      ).toEqual({ ok: false, reason: "invalid_room" });
    }
  });

  it("applies stricter room origin policy to browsers", () => {
    const grants = [{ room: "secure:*", ops: ["subscribe" as const] }];
    expect(
      authorizeRoomOp({
        rules,
        grants,
        room: "secure:1",
        op: "subscribe",
        origin: "https://APP.example.com:443",
      }).ok
    ).toBe(true);
    expect(
      authorizeRoomOp({
        rules,
        grants,
        room: "secure:1",
        op: "subscribe",
        origin: "https://evil.example.com",
      })
    ).toEqual({ ok: false, reason: "origin_not_allowed" });
  });

  it("checks project origins and origin-less clients", () => {
    const key = {
      allowedOrigins: ["https://app.example.com"],
      allowNoOrigin: false,
    };
    expect(isOriginAllowedForKey(key, "https://app.example.com")).toBe(true);
    expect(isOriginAllowedForKey(key, "http://app.example.com")).toBe(false);
    expect(isOriginAllowedForKey(key, null)).toBe(false);
    expect(isOriginAllowedForKey({ ...key, allowNoOrigin: true }, null)).toBe(
      true
    );
  });
});
