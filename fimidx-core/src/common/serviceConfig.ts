import { z } from "zod";
import { envVars } from "../definitions/coreConfig.js";

/**
 * Small per-service config getters. Each one validates only the env vars it
 * needs, so a service (e.g. fimidx-realtime) can start without unrelated web
 * secrets. `getCoreConfig()` remains the all-in-one config for ixtb-nextjs and
 * fimidx-node-server.
 */

export const mongoConfigSchema = z.object({
  uri: z.string({ message: `${envVars.MONGO_URI} is not set` }).min(1),
  dbName: z.string({ message: `${envVars.MONGO_DB_NAME} is not set` }).min(1),
});

export type MongoConfig = z.infer<typeof mongoConfigSchema>;

export function getMongoConfig(): MongoConfig {
  return mongoConfigSchema.parse({
    uri: process.env[envVars.MONGO_URI],
    dbName: process.env[envVars.MONGO_DB_NAME],
  });
}

export const redisConfigSchema = z.object({
  url: z
    .string({ message: `${envVars.REDIS_URL} is not set` })
    .regex(/^rediss?:\/\//, {
      message: `${envVars.REDIS_URL} must be a redis:// or rediss:// URL`,
    }),
  /**
   * Prefix for every realtime Redis key and pub/sub channel. Redis Pub/Sub is
   * not scoped by DB index, so isolation between environments and test runs
   * must come from this prefix.
   */
  keyPrefix: z
    .string()
    .regex(/^[\w.\-]+:([\w.\-]+:)*$/, {
      message: `${envVars.REDIS_KEY_PREFIX} must be colon-terminated segments, e.g. "prod:"`,
    })
    .default("fimidx:"),
});

export type RedisConfig = z.infer<typeof redisConfigSchema>;

export function getRedisConfig(): RedisConfig {
  return redisConfigSchema.parse({
    url: process.env[envVars.REDIS_URL],
    keyPrefix: process.env[envVars.REDIS_KEY_PREFIX] || undefined,
  });
}

export const jwtConfigSchema = z.object({
  secret: z.string({ message: `${envVars.JWT_SECRET} is not set` }).min(1),
});

export function getJwtConfig() {
  return jwtConfigSchema.parse({ secret: process.env[envVars.JWT_SECRET] });
}

export const storageConfigSchema = z.object({
  type: z.enum(["mongo"], { message: `${envVars.STORAGE_TYPE} is not set` }),
});

export function getStorageConfig() {
  return storageConfigSchema.parse({
    type: process.env[envVars.STORAGE_TYPE] || "mongo",
  });
}
