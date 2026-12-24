import { afterEach, describe, expect, it } from "vitest";
import { envVars } from "../../definitions/coreConfig.js";
import { getCoreConfig } from "../getCoreConfig.js";
import {
  getJwtConfig,
  getMongoConfig,
  getRedisConfig,
  getStorageConfig,
} from "../serviceConfig.js";

const originalEnv = process.env;

function withEnv(env: NodeJS.ProcessEnv) {
  process.env = { ...env };
}

describe("service config", () => {
  afterEach(() => {
    process.env = originalEnv;
  });

  it("loads Mongo and Redis config without web-only secrets", () => {
    withEnv({
      [envVars.MONGO_URI]: "mongodb://localhost:27017",
      [envVars.MONGO_DB_NAME]: "realtime-only",
      [envVars.REDIS_URL]: "redis://127.0.0.1:6379",
    });

    expect(getMongoConfig()).toEqual({
      uri: "mongodb://localhost:27017",
      dbName: "realtime-only",
    });
    expect(getRedisConfig()).toEqual({
      url: "redis://127.0.0.1:6379",
      keyPrefix: "fimidx:",
      tls: { rejectUnauthorized: true },
    });
    expect(getStorageConfig()).toEqual({ type: "mongo" });

    // The all-in-one config still demands Resend, Better Auth, fimidara...
    expect(() => getCoreConfig()).toThrow();
  });

  it("validates Redis URL and key prefix", () => {
    withEnv({ [envVars.REDIS_URL]: "http://nope" });
    expect(() => getRedisConfig()).toThrow(/redis:\/\//);

    withEnv({
      [envVars.REDIS_URL]: "redis://127.0.0.1:6379",
      [envVars.REDIS_KEY_PREFIX]: "no-colon",
    });
    expect(() => getRedisConfig()).toThrow(/colon-terminated/);

    withEnv({
      [envVars.REDIS_URL]: "rediss://cache:6380",
      [envVars.REDIS_KEY_PREFIX]: "prod:eu:",
    });
    expect(getRedisConfig().keyPrefix).toBe("prod:eu:");

    withEnv({
      [envVars.REDIS_URL]: "rediss://cache:6380",
      [envVars.REDIS_TLS_CA_FILE]: "/etc/redis/ca.pem",
      [envVars.REDIS_TLS_CERT_FILE]: "/etc/redis/client.pem",
      [envVars.REDIS_TLS_KEY_FILE]: "/etc/redis/client.key",
      [envVars.REDIS_TLS_REJECT_UNAUTHORIZED]: "false",
    });
    expect(getRedisConfig().tls).toEqual({
      caFile: "/etc/redis/ca.pem",
      certFile: "/etc/redis/client.pem",
      keyFile: "/etc/redis/client.key",
      rejectUnauthorized: false,
    });

    withEnv({
      [envVars.REDIS_URL]: "rediss://cache:6380",
      [envVars.REDIS_TLS_REJECT_UNAUTHORIZED]: "no",
    });
    expect(() => getRedisConfig()).toThrow();
  });

  it("reports missing values by env var name", () => {
    withEnv({});
    expect(() => getMongoConfig()).toThrow(/MONGO_URI is not set/);
    expect(() => getRedisConfig()).toThrow(/REDIS_URL is not set/);
    expect(() => getJwtConfig()).toThrow(/JWT_SECRET is not set/);
  });
});
