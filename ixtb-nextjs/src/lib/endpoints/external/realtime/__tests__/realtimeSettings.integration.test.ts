import { generateKeyPairSync } from "node:crypto";
import type { IClientToken } from "fimidx-core/definitions/clientToken";
import { kByTypes } from "fimidx-core/definitions/other";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { kId0 } from "fimidx-core/definitions/system";
import {
  createRedisClient,
  waitForRedisReady,
} from "fimidx-core/db/fimidx.redis";
import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import { decodeControlMessage } from "fimidx-core/realtime/control";
import { RealtimePolicyCache } from "fimidx-core/realtime/policyCache";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import {
  addClientToken,
  addGroup,
  addProject,
} from "fimidx-core/serverHelpers/index";
import { createStorageRealtimePolicyLoader } from "fimidx-core/serverHelpers/realtime/realtimePolicyLoader";
import { createDefaultStorage } from "fimidx-core/storage/config";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addRealtimeKeyEndpoint } from "../addRealtimeKeyEndpoint";
import { addRealtimeRuleEndpoint } from "../addRealtimeRuleEndpoint";
import { deleteRealtimeKeyEndpoint } from "../deleteRealtimeKeyEndpoint";
import { deleteRealtimeRuleEndpoint } from "../deleteRealtimeRuleEndpoint";
import { getRealtimeKeysEndpoint } from "../getRealtimeKeysEndpoint";
import { getRealtimeRulesEndpoint } from "../getRealtimeRulesEndpoint";
import { updateRealtimeKeyEndpoint } from "../updateRealtimeKeyEndpoint";
import { updateRealtimeRuleEndpoint } from "../updateRealtimeRuleEndpoint";

const by = `user_${uuidv7()}`;

function publicKey() {
  const { publicKey } = generateKeyPairSync("ed25519");
  return publicKey.export({ format: "jwk" }).x as string;
}

function asSession(clientToken: IClientToken) {
  return {
    clientToken,
    getBy: () => ({ by: clientToken.id, byType: kByTypes.clientToken }),
  } as never;
}

function call<T>(
  endpoint: (params: never) => Promise<T>,
  clientToken: IClientToken,
  body: unknown,
) {
  return endpoint({
    req: { json: async () => body },
    ctx: { params: Promise.resolve({}) },
    session: asSession(clientToken),
  } as never);
}

/** "ok", an HTTP status, or "invalid" for schema errors. */
function outcome(promise: Promise<unknown>) {
  return promise.then(
    () => "ok",
    (error: { statusCode?: number; name?: string }) =>
      error.statusCode ?? (error.name === "ZodError" ? "invalid" : error),
  );
}

describe("realtime key and rule endpoints", () => {
  let orgId: string;
  let projectA: string;
  let projectB: string;
  let configurer: IClientToken;
  let reader: IClientToken;
  let subscriber: ReturnType<typeof createRedisClient>;
  const invalidated: string[] = [];

  beforeAll(async () => {
    const { group } = await addGroup({
      args: { projectId: kId0, name: `org ${uuidv7()}`, description: "" },
      by,
      byType: kByTypes.user,
      groupId: kId0,
    });
    orgId = group.id;
    const projects = await Promise.all(
      ["a", "b"].map((name) =>
        addProject({
          args: { orgId, name: `${name} ${uuidv7()}`, description: "" },
          by,
          byType: kByTypes.user,
        }),
      ),
    );
    [projectA, projectB] = projects.map(({ project }) => project.id);

    const token = async (action: string) =>
      (
        await addClientToken({
          args: {
            projectId: projectA,
            groupId: orgId,
            name: `token ${uuidv7()}`,
            description: "",
            permissions: [{ action, target: projectA }],
          },
          by,
          byType: kByTypes.user,
        })
      ).clientToken as IClientToken;
    configurer = await token(kFimidxPermissions.realtime.configure);
    reader = await token(kFimidxPermissions.realtime.read);

    subscriber = createRedisClient({
      name: "realtime-settings-test",
      enableOfflineQueue: true,
    });
    await waitForRedisReady(subscriber);
    await subscriber.subscribe(
      new RealtimeRedisKeys(getRedisConfig().keyPrefix).controlChannel(),
    );
    subscriber.on("message", (_channel, raw) => {
      const message = decodeControlMessage(raw);
      if (message?.type === "policy.invalidate") {
        invalidated.push(message.projectId);
      }
    });
  });

  afterAll(async () => {
    subscriber?.disconnect();
  });

  async function expectInvalidation(projectId: string) {
    const deadline = Date.now() + 2_000;
    while (!invalidated.includes(projectId)) {
      if (Date.now() > deadline) throw new Error("No policy.invalidate");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    invalidated.length = 0;
  }

  it("rotates keys: two active, disable the old one, then delete it", async () => {
    const cache = new RealtimePolicyCache(
      createStorageRealtimePolicyLoader(createDefaultStorage()),
    );
    subscriber.on("message", (_channel, raw) => {
      const message = decodeControlMessage(raw);
      if (message?.type === "policy.invalidate") {
        cache.invalidate(message.projectId);
      }
    });

    const { key: oldKey } = await call(addRealtimeKeyEndpoint, configurer, {
      projectId: projectA,
      name: "old",
      publicKey: publicKey(),
      allowedOrigins: ["https://app.example.com"],
    });
    await expectInvalidation(projectA);
    expect(oldKey).toMatchObject({
      projectId: projectA,
      groupId: orgId,
      status: "active",
      createdBy: configurer.id,
    });
    expect(await cache.getActiveKey(projectA, oldKey.kid)).toBeDefined();

    const { key: newKey } = await call(addRealtimeKeyEndpoint, configurer, {
      projectId: projectA,
      name: "new",
      publicKey: publicKey(),
    });
    await expectInvalidation(projectA);
    expect(
      (await cache.getActiveKeys(projectA)).map((k) => k.kid).sort(),
    ).toEqual([oldKey.kid, newKey.kid].sort());

    const { key: disabled } = await call(
      updateRealtimeKeyEndpoint,
      configurer,
      {
        projectId: projectA,
        keyId: oldKey.id,
        update: { status: "disabled" },
      },
    );
    await expectInvalidation(projectA);
    expect(disabled.status).toBe("disabled");
    expect(await cache.getActiveKey(projectA, oldKey.kid)).toBeUndefined();
    expect(await cache.getActiveKey(projectA, newKey.kid)).toBeDefined();

    await call(deleteRealtimeKeyEndpoint, configurer, {
      projectId: projectA,
      keyId: oldKey.id,
    });
    await expectInvalidation(projectA);
    const { keys } = await call(getRealtimeKeysEndpoint, configurer, {
      projectId: projectA,
    });
    expect(keys.map((k) => k.id)).toEqual([newKey.id]);
    expect(
      await outcome(
        call(deleteRealtimeKeyEndpoint, configurer, {
          projectId: projectA,
          keyId: oldKey.id,
        }),
      ),
    ).toBe(404);
  });

  it("rejects duplicate keys, bad input and the key limit", async () => {
    const shared = publicKey();
    await call(addRealtimeKeyEndpoint, configurer, {
      projectId: projectA,
      name: "dup",
      publicKey: shared,
    });
    expect(
      await outcome(
        call(addRealtimeKeyEndpoint, configurer, {
          projectId: projectA,
          name: "dup again",
          publicKey: shared,
        }),
      ),
    ).toBe(409);
    expect(
      await outcome(
        call(addRealtimeKeyEndpoint, configurer, {
          projectId: projectA,
          name: "bad",
          publicKey: "not-a-key",
        }),
      ),
    ).toBe("invalid");
    expect(
      await outcome(
        call(addRealtimeKeyEndpoint, configurer, {
          projectId: projectA,
          name: "bad origin",
          publicKey: publicKey(),
          allowedOrigins: ["https://app.example.com/path"],
        }),
      ),
    ).toBe("invalid");
    expect(
      await outcome(
        call(getRealtimeKeysEndpoint, configurer, { projectId: kId0 }),
      ),
    ).toBe("invalid");

    const { keys } = await call(getRealtimeKeysEndpoint, configurer, {
      projectId: projectA,
    });
    for (let i = keys.length; i < 10; i++) {
      await call(addRealtimeKeyEndpoint, configurer, {
        projectId: projectA,
        name: `fill ${i}`,
        publicKey: publicKey(),
      });
    }
    expect(
      await outcome(
        call(addRealtimeKeyEndpoint, configurer, {
          projectId: projectA,
          name: "one too many",
          publicKey: publicKey(),
        }),
      ),
    ).toBe(400);
  });

  it("manages rules with overlap checks and invalidation", async () => {
    const { rule } = await call(addRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      pattern: "post:*",
      clientPublish: true,
    });
    await expectInvalidation(projectA);
    expect(rule).toMatchObject({
      pattern: "post:*",
      clientPublish: true,
      presence: false,
      maxPayloadBytes: 64 * 1024,
    });

    expect(
      await outcome(
        call(addRealtimeRuleEndpoint, configurer, {
          projectId: projectA,
          pattern: "*:123",
        }),
      ),
    ).toBe(409);
    expect(
      await outcome(
        call(addRealtimeRuleEndpoint, configurer, {
          projectId: projectA,
          pattern: "post:**",
        }),
      ),
    ).toBe("invalid");

    const { rule: updated } = await call(
      updateRealtimeRuleEndpoint,
      configurer,
      {
        projectId: projectA,
        ruleId: rule.id,
        update: {
          presence: true,
          history: { maxLength: 100, retentionSec: 3600 },
        },
      },
    );
    await expectInvalidation(projectA);
    expect(updated).toMatchObject({
      pattern: "post:*",
      clientPublish: true,
      presence: true,
      history: { maxLength: 100, retentionSec: 3600 },
    });

    const { rules } = await call(getRealtimeRulesEndpoint, configurer, {
      projectId: projectA,
    });
    expect(rules.map((r) => r.id)).toEqual([rule.id]);

    await call(deleteRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      ruleId: rule.id,
    });
    await expectInvalidation(projectA);
    expect(
      (
        await call(getRealtimeRulesEndpoint, configurer, {
          projectId: projectA,
        })
      ).rules,
    ).toEqual([]);
  });

  it("requires realtime:configure on the target project", async () => {
    const { rule } = await call(addRealtimeRuleEndpoint, configurer, {
      projectId: projectA,
      pattern: "doc:*",
    });

    for (const [endpoint, body] of [
      [getRealtimeRulesEndpoint, { projectId: projectA }],
      [addRealtimeRuleEndpoint, { projectId: projectA, pattern: "x:*" }],
      [
        updateRealtimeRuleEndpoint,
        { projectId: projectA, ruleId: rule.id, update: { presence: true } },
      ],
      [deleteRealtimeRuleEndpoint, { projectId: projectA, ruleId: rule.id }],
      [getRealtimeKeysEndpoint, { projectId: projectA }],
    ] as const) {
      expect(await outcome(call(endpoint as never, reader, body))).toBe(403);
    }

    // Same org, but the token's grant is only on project A.
    expect(
      await outcome(
        call(addRealtimeRuleEndpoint, configurer, {
          projectId: projectB,
          pattern: "doc:*",
        }),
      ),
    ).toBe(403);
    // An org-wide token may configure B, but still can't reach A's ids
    // through it.
    const { clientToken: orgConfigurer } = await addClientToken({
      args: {
        projectId: kId0,
        groupId: orgId,
        name: `org token ${uuidv7()}`,
        description: "",
        permissions: [
          { action: kFimidxPermissions.realtime.configure, target: orgId },
        ],
      },
      by,
      byType: kByTypes.user,
    });
    expect(
      await outcome(
        call(deleteRealtimeRuleEndpoint, orgConfigurer as IClientToken, {
          projectId: projectB,
          ruleId: rule.id,
        }),
      ),
    ).toBe(404);
    expect(
      (
        await call(getRealtimeRulesEndpoint, configurer, {
          projectId: projectA,
        })
      ).rules.map((r) => r.id),
    ).toContain(rule.id);
  });
});
