import { afterAll, describe, expect, it } from "vitest";
import { getMongoConnection } from "../../db/fimidx.mongo.js";
import { createRedisClient, waitForRedisReady } from "../../db/fimidx.redis.js";
import { envVars } from "../../definitions/coreConfig.js";
import { deleteRunOwnedRedisKeys } from "../setup.js";
import {
  assertApprovedHosts,
  assertRunOwnedMongoDb,
  assertRunOwnedRedisPrefix,
  getUriHosts,
  kTestRunEnvVars,
  makeTestRunId,
  prepareTestRunEnv,
  UnsafeTestCleanupError,
} from "../testRun.js";

function makeEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    [envVars.MONGO_URI]: "mongodb://user:pw@a.mongo.test:1,b.mongo.test:2/x",
    [envVars.MONGO_DB_NAME]: "fimidx-core-test",
    [envVars.REDIS_URL]: "redis://127.0.0.1:6379",
    ...overrides,
  };
}

describe("prepareTestRunEnv", () => {
  it("derives run-owned Mongo DB and Redis prefix", () => {
    const env = makeEnv({ [kTestRunEnvVars.runId]: "abc123def456" });
    const overrides = prepareTestRunEnv({ isolateMongoDb: true, env });
    expect(overrides[envVars.MONGO_DB_NAME]).toBe("fimidx-core-test-abc123def456");
    expect(env[kTestRunEnvVars.ownedMongoDbName]).toBe(
      "fimidx-core-test-abc123def456"
    );
    expect(env[envVars.REDIS_KEY_PREFIX]).toBe("test:abc123def456:");
  });

  it("is idempotent and keeps DB name when not isolating", () => {
    const env = makeEnv({ [kTestRunEnvVars.runId]: "abc123def456" });
    prepareTestRunEnv({ isolateMongoDb: true, env });
    prepareTestRunEnv({ isolateMongoDb: true, env });
    expect(env[envVars.MONGO_DB_NAME]).toBe("fimidx-core-test-abc123def456");

    const e2eEnv = makeEnv({ [kTestRunEnvVars.runId]: "abc123def456" });
    prepareTestRunEnv({ isolateMongoDb: false, env: e2eEnv });
    expect(e2eEnv[envVars.MONGO_DB_NAME]).toBe("fimidx-core-test");
  });

  it("gives concurrent runs distinct names", () => {
    const a = makeEnv();
    const b = makeEnv();
    prepareTestRunEnv({ isolateMongoDb: true, env: a });
    prepareTestRunEnv({ isolateMongoDb: true, env: b });
    expect(a[envVars.MONGO_DB_NAME]).not.toBe(b[envVars.MONGO_DB_NAME]);
    expect(a[envVars.REDIS_KEY_PREFIX]).not.toBe(b[envVars.REDIS_KEY_PREFIX]);
  });
});

describe("cleanup guards", () => {
  function preparedEnv(overrides: NodeJS.ProcessEnv = {}) {
    const env = makeEnv(overrides);
    prepareTestRunEnv({ isolateMongoDb: true, env });
    return env;
  }

  it("accepts the run-owned Mongo DB", () => {
    const env = preparedEnv();
    expect(assertRunOwnedMongoDb(env[envVars.MONGO_DB_NAME]!, env)).toBe(
      env[envVars.MONGO_DB_NAME]
    );
  });

  it("refuses other Mongo DBs", () => {
    const env = preparedEnv();
    expect(() => assertRunOwnedMongoDb("fimidx-core-test", env)).toThrow(
      UnsafeTestCleanupError
    );
    expect(() => assertRunOwnedMongoDb("fimidx-prod", env)).toThrow(
      UnsafeTestCleanupError
    );
  });

  it("refuses outside test mode", () => {
    const env = preparedEnv({ NODE_ENV: "development" });
    expect(() =>
      assertRunOwnedMongoDb(env[envVars.MONGO_DB_NAME]!, env)
    ).toThrow(/NODE_ENV/);
    expect(() => assertRunOwnedRedisPrefix(env)).toThrow(/NODE_ENV/);
  });

  it("refuses unapproved hosts", () => {
    const env = preparedEnv({
      [envVars.MONGO_URI]: "mongodb+srv://u:p@cluster0.example.mongodb.net/x",
    });
    expect(() =>
      assertRunOwnedMongoDb(env[envVars.MONGO_DB_NAME]!, env)
    ).toThrow(/not an approved test host/);

    const redisEnv = preparedEnv({
      [envVars.REDIS_URL]: "rediss://prod-cache.example.com:6380",
    });
    expect(() => assertRunOwnedRedisPrefix(redisEnv)).toThrow(
      /not an approved test host/
    );
  });

  it("allows explicitly approved hosts", () => {
    expect(() =>
      assertApprovedHosts(
        "redis://ci-redis:6379",
        "Redis",
        makeEnv({ [kTestRunEnvVars.approvedHosts]: "ci-redis" })
      )
    ).not.toThrow();
  });

  it("refuses a Redis prefix that is not run-owned", () => {
    const env = preparedEnv();
    env[envVars.REDIS_KEY_PREFIX] = "dev:";
    expect(() => assertRunOwnedRedisPrefix(env)).toThrow(/run-owned prefix/);
  });

  it("parses hosts without leaking credentials", () => {
    expect(getUriHosts("mongodb://u:secret@h1:1,h2:2/db?x=1")).toEqual([
      "h1",
      "h2",
    ]);
  });
});

describe("shared Mongo and Redis isolation", () => {
  const otherPrefix = `test:${makeTestRunId()}:`;
  const ownPrefix = process.env[envVars.REDIS_KEY_PREFIX]!;
  const client = createRedisClient({
    name: "test-run-isolation",
    enableOfflineQueue: true,
  });

  afterAll(async () => {
    await client.del(`${otherPrefix}survivor`);
    client.disconnect();
  });

  it("is connected to this run's own Mongo DB", async () => {
    const { connection, promise } = getMongoConnection();
    await promise;
    expect(connection!.db!.databaseName).toBe(
      process.env[kTestRunEnvVars.ownedMongoDbName]
    );
    expect(connection!.db!.databaseName).toContain(
      process.env[kTestRunEnvVars.runId]
    );
  });

  it("deletes only this run's Redis keys", async () => {
    await waitForRedisReady(client);
    await client.set(`${ownPrefix}doomed`, "1");
    await client.set(`${otherPrefix}survivor`, "1");

    const deleted = await deleteRunOwnedRedisKeys();
    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await client.exists(`${ownPrefix}doomed`)).toBe(0);
    expect(await client.get(`${otherPrefix}survivor`)).toBe("1");
  });

  it("does not deliver pub/sub messages across run prefixes", async () => {
    const subscriber = createRedisClient({
      name: "test-run-isolation-sub",
      enableOfflineQueue: true,
    });
    const received: string[] = [];
    try {
      await subscriber.psubscribe(`${ownPrefix}*`);
      subscriber.on("pmessage", (_pattern, channel) => received.push(channel));
      await client.publish(`${otherPrefix}room`, "x");
      await client.publish(`${ownPrefix}room`, "y");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(received).toEqual([`${ownPrefix}room`]);
    } finally {
      subscriber.disconnect();
    }
  });
});
