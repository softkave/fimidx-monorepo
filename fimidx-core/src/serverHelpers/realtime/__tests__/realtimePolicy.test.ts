import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeControlMessage } from "../../../realtime/control.js";
import { RealtimePolicyCache } from "../../../realtime/policyCache.js";
import { selectRuleForRoom } from "../../../realtime/rooms.js";
import { createDefaultStorage } from "../../../storage/config.js";
import {
  makeRealtimeTestKeyPair,
  makeRealtimeTestProject,
  makeRealtimeTestRedis,
  seedRealtimePolicy,
} from "../../../vitest/realtime.js";
import {
  addRealtimeKey,
  deleteRealtimeKey,
  getRealtimeKeys,
  updateRealtimeKey,
} from "../realtimeKeys.js";
import { createStorageRealtimePolicyLoader } from "../realtimePolicyLoader.js";
import {
  addRealtimeRule,
  deleteRealtimeRule,
  getRealtimeRules,
  updateRealtimeRule,
} from "../realtimeRules.js";

describe("realtime policy", () => {
  const storage = createDefaultStorage();
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis.close();
  });

  it("keeps keys and rules isolated per project", async () => {
    const a = makeRealtimeTestProject("a");
    const b = makeRealtimeTestProject("b");
    const seededA = await seedRealtimePolicy({
      project: a,
      rules: [{ pattern: "doc:*" }],
      storage,
      redis,
    });
    await seedRealtimePolicy({
      project: b,
      rules: [{ pattern: "doc:*", clientPublish: true }],
      storage,
      redis,
    });

    const keysA = await getRealtimeKeys({ projectId: a.projectId, storage });
    const rulesA = await getRealtimeRules({ projectId: a.projectId, storage });
    expect(keysA.map((k) => k.kid)).toEqual([seededA.key.kid]);
    expect(rulesA).toHaveLength(1);
    expect(rulesA[0].clientPublish).toBe(false);

    const cache = new RealtimePolicyCache(
      createStorageRealtimePolicyLoader(storage)
    );
    // A kid from project A is unknown in project B.
    expect(await cache.getActiveKey(b.projectId, seededA.key.kid)).toBeUndefined();
    expect(await cache.getActiveKey(a.projectId, seededA.key.kid)).toBeDefined();

    // Mutating B can't reach A's records, even with A's ids.
    await expect(
      updateRealtimeKey({
        projectId: b.projectId,
        keyId: seededA.key.id,
        args: { status: "disabled" },
        by: b.by,
        byType: b.byType,
        storage,
        redis,
      })
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      deleteRealtimeKey({
        projectId: b.projectId,
        keyId: seededA.key.id,
        by: b.by,
        byType: b.byType,
        storage,
        redis,
      })
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      deleteRealtimeRule({
        projectId: b.projectId,
        ruleId: rulesA[0].id,
        by: b.by,
        byType: b.byType,
        storage,
        redis,
      })
    ).rejects.toMatchObject({ statusCode: 404 });
    const keysAfter = await getRealtimeKeys({ projectId: a.projectId, storage });
    expect(keysAfter[0].status).toBe("active");
    expect(
      await getRealtimeRules({ projectId: a.projectId, storage })
    ).toHaveLength(1);
  });

  it("rejects overlapping rules of equal priority", async () => {
    const p = makeRealtimeTestProject();
    await seedRealtimePolicy({
      project: p,
      rules: [{ pattern: "doc:*:edit" }, { pattern: "doc:123:edit" }],
      storage,
      redis,
    });

    await expect(
      addRealtimeRule({ ...p, args: { pattern: "doc:abc:*" }, storage, redis })
    ).rejects.toMatchObject({ statusCode: 409 });

    // Different segment counts never overlap; more literals take precedence.
    await addRealtimeRule({ ...p, args: { pattern: "doc:*" }, storage, redis });
    await addRealtimeRule({
      ...p,
      args: { pattern: "doc:shared:edit" },
      storage,
      redis,
    });
    const rules = await getRealtimeRules({ projectId: p.projectId, storage });
    expect(selectRuleForRoom(rules, "doc:123:edit")?.pattern).toBe(
      "doc:123:edit"
    );
    expect(selectRuleForRoom(rules, "doc:9:edit")?.pattern).toBe("doc:*:edit");
    expect(selectRuleForRoom(rules, "chat:1")).toBeUndefined();
  });

  it("rejects an update that introduces overlap", async () => {
    const p = makeRealtimeTestProject();
    const { rules } = await seedRealtimePolicy({
      project: p,
      rules: [{ pattern: "a:*:x" }, { pattern: "b:*:x" }],
      storage,
      redis,
    });
    await expect(
      updateRealtimeRule({
        ...p,
        ruleId: rules[1].id,
        args: { pattern: "*:1:x" },
        storage,
        redis,
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    const updated = await updateRealtimeRule({
      ...p,
      ruleId: rules[1].id,
      args: { presence: true },
      storage,
      redis,
    });
    expect(updated.presence).toBe(true);
    expect(updated.pattern).toBe("b:*:x");
    expect(updated.maxPayloadBytes).toBe(64 * 1024);
  });

  it("rejects duplicate public keys and enforces the key cap", async () => {
    const p = makeRealtimeTestProject();
    const keyPair = makeRealtimeTestKeyPair();
    await seedRealtimePolicy({ project: p, keyPair, storage, redis });
    await expect(
      addRealtimeKey({
        ...p,
        args: { name: "dup", publicKey: keyPair.publicKey },
        storage,
        redis,
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    for (let i = 1; i < 10; i++) {
      await addRealtimeKey({
        ...p,
        args: { name: `k${i}`, publicKey: makeRealtimeTestKeyPair().publicKey },
        storage,
        redis,
      });
    }
    await expect(
      addRealtimeKey({
        ...p,
        args: { name: "over", publicKey: makeRealtimeTestKeyPair().publicKey },
        storage,
        redis,
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("publishes invalidations and the cache drops stale policy", async () => {
    const p = makeRealtimeTestProject();
    const sub = await makeRealtimeTestRedis("realtime-test-sub");
    const received: unknown[] = [];
    await sub.redis.subscribe(sub.keys.controlChannel());
    sub.redis.on("message", (_channel, message) => {
      received.push(decodeControlMessage(message));
    });

    try {
      const { key } = await seedRealtimePolicy({ project: p, storage, redis });
      const cache = new RealtimePolicyCache(
        createStorageRealtimePolicyLoader(storage)
      );
      expect(await cache.getActiveKey(p.projectId, key.kid)).toBeDefined();

      await updateRealtimeKey({
        ...p,
        keyId: key.id,
        args: { status: "disabled" },
        storage,
        redis,
      });
      // Still cached until invalidated.
      expect(await cache.getActiveKey(p.projectId, key.kid)).toBeDefined();

      await expect
        .poll(() =>
          received.some(
            (m) =>
              (m as { type: string; projectId: string }).type ===
                "policy.invalidate" &&
              (m as { projectId: string }).projectId === p.projectId
          )
        )
        .toBe(true);
      cache.invalidate(p.projectId);
      expect(await cache.getActiveKey(p.projectId, key.kid)).toBeUndefined();

      await deleteRealtimeKey({ ...p, keyId: key.id, storage, redis });
      expect(await getRealtimeKeys({ projectId: p.projectId, storage })).toEqual(
        []
      );
    } finally {
      await sub.close();
    }
  });

  it("expires cached policy after the TTL and fails closed on load errors", async () => {
    let now = 0;
    let calls = 0;
    let fail = false;
    const cache = new RealtimePolicyCache(
      {
        loadKeys: async () => {
          calls++;
          if (fail) throw new Error("storage down");
          return [];
        },
        loadRules: async () => [],
      },
      { ttlMs: 1_000, now: () => now }
    );

    await Promise.all([cache.getRules("p"), cache.getRules("p")]);
    expect(calls).toBe(1);
    now = 500;
    await cache.getRules("p");
    expect(calls).toBe(1);
    now = 1_500;
    fail = true;
    await expect(cache.getActiveKey("p", "k")).rejects.toThrow("storage down");
    fail = false;
    await cache.getRules("p");
    expect(calls).toBe(3);
  });

  it("does not let an in-flight load repopulate after invalidation", async () => {
    let release!: () => void;
    let calls = 0;
    const cache = new RealtimePolicyCache({
      loadKeys: async () => {
        calls++;
        if (calls === 1) {
          await new Promise<void>((resolve) => (release = resolve));
        }
        return [];
      },
      loadRules: async () => [],
    });

    const first = cache.getRules("p");
    await new Promise((resolve) => setTimeout(resolve, 10));
    cache.invalidate("p");
    release();
    await first;
    await cache.getRules("p");
    expect(calls).toBe(2);
  });
});
