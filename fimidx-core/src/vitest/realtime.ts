import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { getRedisConfig } from "../common/serviceConfig.js";
import { createRedisClient, waitForRedisReady } from "../db/fimidx.redis.js";
import {
  type IRealtimeTokenClaims,
  kRealtimeAudience,
} from "../definitions/realtime.js";
import { signRealtimeToken } from "../realtime/token.js";
import type { AddRealtimeRuleArgs } from "../serverHelpers/realtime/realtimeRules.js";
import {
  addRealtimeKey,
  defaultRealtimeIssuer,
} from "../serverHelpers/realtime/realtimeKeys.js";
import { addRealtimeRule } from "../serverHelpers/realtime/realtimeRules.js";
import type { RealtimeRedisContext } from "../serverHelpers/realtime/realtimeRedis.js";
import { RealtimeRedisKeys } from "../realtime/redisKeys.js";
import type { IObjStorage } from "../storage/types.js";
import { assertRunOwnedRedisPrefix } from "./testRun.js";

export interface RealtimeTestKeyPair {
  privateKey: KeyObject;
  /** Raw 32-byte public key, base64url (JWK `x`). */
  publicKey: string;
}

export function makeRealtimeTestKeyPair(): RealtimeTestKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  return { privateKey, publicKey: jwk.x as string };
}

export function makeRealtimeTestProject(prefix = "rt") {
  const id = uuidv7();
  return {
    projectId: `${prefix}_project_${id}`,
    groupId: `${prefix}_group_${id}`,
    by: `${prefix}_user_${id}`,
    byType: "user",
  };
}

/** Redis context on a dedicated connection under this run's key prefix. */
export async function makeRealtimeTestRedis(
  name = "realtime-test"
): Promise<RealtimeRedisContext & { close: () => Promise<void> }> {
  assertRunOwnedRedisPrefix();
  const { keyPrefix } = getRedisConfig();
  const redis = createRedisClient({ name, enableOfflineQueue: true });
  await waitForRedisReady(redis, 5_000);
  return {
    redis,
    keys: new RealtimeRedisKeys(keyPrefix),
    close: async () => {
      redis.disconnect();
    },
  };
}

/** Valid claims for `project`, overridable per test. */
export function makeRealtimeTestClaims(
  project: { projectId: string },
  overrides: Partial<IRealtimeTokenClaims> = {}
): IRealtimeTokenClaims {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: defaultRealtimeIssuer(project.projectId),
    aud: kRealtimeAudience,
    sub: `user_${uuidv7()}`,
    pid: project.projectId,
    iat,
    exp: iat + 5 * 60,
    jti: uuidv7(),
    grants: [],
    ...overrides,
  };
}

export function signRealtimeTestToken(params: {
  keyPair: RealtimeTestKeyPair;
  kid: string;
  claims: IRealtimeTokenClaims;
}) {
  return signRealtimeToken({
    privateKey: params.keyPair.privateKey,
    kid: params.kid,
    claims: params.claims,
  });
}

/** Seeds an active key and the given rules for a project. */
export async function seedRealtimePolicy(params: {
  project: ReturnType<typeof makeRealtimeTestProject>;
  rules?: AddRealtimeRuleArgs[];
  keyPair?: RealtimeTestKeyPair;
  allowedOrigins?: string[];
  allowNoOrigin?: boolean;
  storage?: IObjStorage;
  redis?: RealtimeRedisContext;
}) {
  const { project, storage, redis } = params;
  const keyPair = params.keyPair ?? makeRealtimeTestKeyPair();
  const key = await addRealtimeKey({
    ...project,
    args: {
      name: "test key",
      publicKey: keyPair.publicKey,
      allowedOrigins: params.allowedOrigins ?? [],
      allowNoOrigin: params.allowNoOrigin ?? true,
    },
    storage,
    redis,
  });
  const rules = [];
  for (const rule of params.rules ?? []) {
    rules.push(
      await addRealtimeRule({ ...project, args: rule, storage, redis })
    );
  }

  return { key, keyPair, rules };
}
