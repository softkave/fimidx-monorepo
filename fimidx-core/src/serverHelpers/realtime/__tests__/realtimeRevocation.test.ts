import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kRealtimeCloseCodes } from "../../../definitions/realtime.js";
import { evaluateConnectionAccess } from "../../../realtime/access.js";
import { decodeControlMessage } from "../../../realtime/control.js";
import { RealtimePolicyCache } from "../../../realtime/policyCache.js";
import {
  isRoomRevoked,
  RealtimeRevocations,
} from "../../../realtime/revocations.js";
import { verifyRealtimeToken } from "../../../realtime/token.js";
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
import { updateRealtimeRule } from "../realtimeRules.js";
import { revokeRealtimeAccess } from "../revokeRealtimeAccess.js";

describe("realtime revocations", () => {
  const storage = createDefaultStorage();
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  let revocations: RealtimeRevocations;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    revocations = new RealtimeRevocations(redis.redis, redis.keys);
  });

  afterAll(async () => {
    await redis.close();
  });

  it("denies a single token by jti, scoped to its project", async () => {
    const a = makeRealtimeTestProject();
    const b = makeRealtimeTestProject();
    const claims = makeRealtimeTestClaims(a);
    await revokeRealtimeAccess({ projectId: a.projectId, jti: claims.jti }, redis);

    expect(
      (await revocations.check({ projectId: a.projectId, ...claims })).connection
    ).toBe(true);
    expect(
      (await revocations.check({ projectId: b.projectId, ...claims })).connection
    ).toBe(false);
    // Another token for the same subject is unaffected.
    expect(
      (
        await revocations.check({
          projectId: a.projectId,
          ...claims,
          jti: "other",
        })
      ).connection
    ).toBe(false);
  });

  it("subject cutoffs deny older tokens only, whichever key signed them", async () => {
    const project = makeRealtimeTestProject();
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const sub = "user_1";
    await revocations.revoke({ projectId: project.projectId, sub, nowMs });

    const check = (iat: number) =>
      revocations.check({
        projectId: project.projectId,
        jti: `j${iat}`,
        sub,
        iat,
        nowMs,
      });
    expect((await check(nowSec - 60)).connection).toBe(true);
    expect((await check(nowSec)).connection).toBe(true);
    expect((await check(nowSec + 1)).connection).toBe(false);

    // Key rotation doesn't bypass the cutoff: revocation is per subject,
    // independent of kid.
    const { key, keyPair } = await seedRealtimePolicy({
      project,
      storage,
      redis,
    });
    const rotated = makeRealtimeTestKeyPair();
    const { key: rotatedKey } = await seedRealtimePolicy({
      project,
      keyPair: rotated,
      storage,
      redis,
    });
    const policy = new RealtimePolicyCache(
      createStorageRealtimePolicyLoader(storage)
    );
    for (const [pair, kid] of [
      [keyPair, key.kid],
      [rotated, rotatedKey.kid],
    ] as const) {
      const token = signRealtimeTestToken({
        keyPair: pair,
        kid,
        claims: makeRealtimeTestClaims(project, { sub, iat: nowSec - 5, exp: nowSec + 300 }),
      });
      const verified = await verifyRealtimeToken({
        token,
        getActiveKey: (pid, k) => policy.getActiveKey(pid, k),
      });
      const result = await evaluateConnectionAccess({
        identity: { claims: verified.claims, kid },
        rooms: [],
        policy,
        revocations,
      });
      expect(result.close?.code).toBe(kRealtimeCloseCodes.forbidden);
    }
  });

  it("expires cutoffs after the longest affected token lifetime", async () => {
    const project = makeRealtimeTestProject();
    const nowMs = Date.now();
    const iat = Math.floor(nowMs / 1000) - 1;
    await revocations.revoke({ projectId: project.projectId, sub: "u", nowMs });
    const key = redis.keys.revokedSubject(project.projectId, "u");

    const ttl = await redis.redis.pttl(key);
    expect(ttl).toBeGreaterThan(RealtimeRevocations.retentionMs() - 5_000);
    expect(ttl).toBeLessThanOrEqual(RealtimeRevocations.retentionMs());

    const at = (offsetMs: number) =>
      revocations.check({
        projectId: project.projectId,
        jti: "j",
        sub: "u",
        iat,
        nowMs: nowMs + offsetMs,
      });
    expect((await at(RealtimeRevocations.retentionMs() - 1)).connection).toBe(true);
    expect((await at(RealtimeRevocations.retentionMs())).connection).toBe(false);

    // Re-revoking keeps the later cutoff and extends retention, never shortens it.
    await revocations.revoke({
      projectId: project.projectId,
      sub: "u",
      nowMs: nowMs - 60_000,
    });
    expect((await at(RealtimeRevocations.retentionMs() - 1)).connection).toBe(true);
    expect(await redis.redis.pttl(key)).toBeGreaterThan(ttl - 5_000);
  });

  it("scopes revocations to room patterns", async () => {
    const project = makeRealtimeTestProject();
    const claims = makeRealtimeTestClaims(project);
    await revokeRealtimeAccess(
      { projectId: project.projectId, sub: claims.sub, roomPattern: "doc:secret:*" },
      redis
    );
    const check = await revocations.check({
      projectId: project.projectId,
      ...claims,
      iat: claims.iat - 1,
    });
    expect(check.connection).toBe(false);
    expect(isRoomRevoked(check, "doc:secret:1")).toBe(true);
    expect(isRoomRevoked(check, "doc:public:1")).toBe(false);
  });

  it("enforces revocations even when the broadcast is missed", async () => {
    const project = makeRealtimeTestProject();
    const { key, keyPair } = await seedRealtimePolicy({
      project,
      rules: [{ pattern: "doc:*" }],
      storage,
      redis,
    });
    const policy = new RealtimePolicyCache(
      createStorageRealtimePolicyLoader(storage)
    );
    const now = Math.floor(Date.now() / 1000);
    const claims = makeRealtimeTestClaims(project, {
      iat: now - 10,
      grants: [{ room: "doc:*", ops: ["subscribe"] }],
    });
    signRealtimeTestToken({ keyPair, kid: key.kid, claims });
    const identity = { claims, kid: key.kid };
    expect(
      await evaluateConnectionAccess({
        identity,
        rooms: [{ room: "doc:1" }],
        policy,
        revocations,
      })
    ).toEqual({ leave: [] });

    // No subscriber is listening; the periodic recheck still reads Redis.
    await revokeRealtimeAccess(
      { projectId: project.projectId, sub: claims.sub, roomPattern: "doc:1" },
      redis
    );
    expect(
      await evaluateConnectionAccess({
        identity,
        rooms: [{ room: "doc:1" }, { room: "doc:2" }],
        policy,
        revocations,
      })
    ).toEqual({ leave: [{ room: "doc:1", reason: "revoked" }] });
  });

  it("removes memberships after rule changes and closes after key disablement", async () => {
    const project = makeRealtimeTestProject();
    const { key, rules } = await seedRealtimePolicy({
      project,
      rules: [{ pattern: "doc:*", presence: true }],
      storage,
      redis,
    });
    const policy = new RealtimePolicyCache(
      createStorageRealtimePolicyLoader(storage)
    );
    const identity = {
      kid: key.kid,
      claims: makeRealtimeTestClaims(project, {
        grants: [{ room: "doc:*", ops: ["subscribe", "presence"] }],
      }),
    };
    const rooms = [{ room: "doc:1", op: "presence" as const }];
    expect(
      await evaluateConnectionAccess({ identity, rooms, policy, revocations })
    ).toEqual({ leave: [] });

    await updateRealtimeRule({
      ...project,
      ruleId: rules[0].id,
      args: { presence: false },
      storage,
      redis,
    });
    policy.invalidate(project.projectId);
    expect(
      await evaluateConnectionAccess({ identity, rooms, policy, revocations })
    ).toEqual({ leave: [{ room: "doc:1", reason: "op_disabled" }] });

    await updateRealtimeKey({
      ...project,
      keyId: key.id,
      args: { status: "disabled" },
      storage,
      redis,
    });
    // A missed invalidation is bounded by the cache TTL; clear() models the
    // reconnect path that drops all cached policy.
    policy.clear();
    const result = await evaluateConnectionAccess({
      identity,
      rooms,
      policy,
      revocations,
    });
    expect(result.close?.code).toBe(kRealtimeCloseCodes.invalidToken);
  });

  it("closes expired connections and fails closed when Redis is down", async () => {
    const project = makeRealtimeTestProject();
    const { key } = await seedRealtimePolicy({ project, storage, redis });
    const policy = new RealtimePolicyCache(
      createStorageRealtimePolicyLoader(storage)
    );
    const claims = makeRealtimeTestClaims(project);
    const expired = await evaluateConnectionAccess({
      identity: { claims, kid: key.kid },
      rooms: [],
      policy,
      revocations,
      nowMs: (claims.exp + 30) * 1000,
    });
    expect(expired.close?.code).toBe(kRealtimeCloseCodes.tokenExpired);

    const broken = await makeRealtimeTestRedis("realtime-test-broken");
    broken.redis.disconnect();
    const down = await evaluateConnectionAccess({
      identity: { claims, kid: key.kid },
      rooms: [],
      policy,
      revocations: new RealtimeRevocations(broken.redis, broken.keys),
    });
    expect(down.close?.code).toBe(kRealtimeCloseCodes.serviceRestart);
  });

  it("broadcasts revocations on the control channel", async () => {
    const project = makeRealtimeTestProject();
    const sub = await makeRealtimeTestRedis("realtime-test-sub");
    const received: unknown[] = [];
    sub.redis.on("message", (_c, m) => received.push(decodeControlMessage(m)));
    await sub.redis.subscribe(sub.keys.controlChannel());
    try {
      await revokeRealtimeAccess(
        { projectId: project.projectId, sub: "u", roomPattern: "a:*" },
        redis
      );
      await expect
        .poll(() => received)
        .toContainEqual({
          type: "revocation",
          projectId: project.projectId,
          sub: "u",
          roomPattern: "a:*",
        });
    } finally {
      await sub.close();
    }
  });

  it("rejects revocations without a target", async () => {
    await expect(
      revokeRealtimeAccess({ projectId: "p" }, redis)
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      revokeRealtimeAccess({ projectId: "p", sub: "u", roomPattern: "bad pattern" }, redis)
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
