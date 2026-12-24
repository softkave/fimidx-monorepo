import { v7 as uuidv7 } from "uuid";
import { kRealtimeLimits } from "fimidx-core/definitions/realtime";
import { kRealtimeConnectionLeaseMs } from "fimidx-core/realtime/limits";
import { z } from "zod";

const intFromEnv = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback);

const envSchema = z.object({
  REALTIME_HOST: z.string().default("0.0.0.0"),
  REALTIME_PORT: z.coerce.number().int().min(0).max(65535).default(4141),
  REALTIME_ADMIN_PORT: z.coerce.number().int().min(0).max(65535).default(4142),
  /** Take the client address from X-Forwarded-For (only behind our proxies). */
  REALTIME_TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /**
   * Proxies in front of the node that append to X-Forwarded-For; the client
   * is that many entries from the right (2 for Cloudflare then fimiproxy).
   */
  REALTIME_TRUSTED_PROXY_HOPS: intFromEnv(1),
  REALTIME_MAX_UNAUTHENTICATED_PER_NODE: intFromEnv(2_000),
  REALTIME_MAX_UNAUTHENTICATED_PER_IP: intFromEnv(20),
  /** Upgrades allowed per IP per 10 seconds on this node. */
  REALTIME_UPGRADES_PER_IP_PER_10S: intFromEnv(60),
  REALTIME_MAX_CONNECTIONS_PER_NODE: intFromEnv(50_000),
  REALTIME_MAX_CONNECTIONS_PER_USER: intFromEnv(50),
  REALTIME_MAX_CONNECTIONS_PER_PROJECT: intFromEnv(10_000),
  REALTIME_PROJECT_MESSAGES_PER_SEC: intFromEnv(2_000),
  REALTIME_USER_MESSAGES_PER_SEC: intFromEnv(100),
  REALTIME_CONNECTION_BYTES_PER_SEC: intFromEnv(1024 * 1024),
  REALTIME_USER_BYTES_PER_SEC: intFromEnv(2 * 1024 * 1024),
  REALTIME_PROJECT_BYTES_PER_SEC: intFromEnv(64 * 1024 * 1024),
  REALTIME_MAX_BACKPRESSURE_BYTES: intFromEnv(1024 * 1024),
  REALTIME_IDLE_TIMEOUT_SEC: z.coerce
    .number()
    .int()
    .refine((v) => v >= 8 && v % 4 === 0, "Must be >= 8 and divisible by 4")
    .default(32),
  REALTIME_DRAIN_BATCH_SIZE: intFromEnv(500),
  /** Close sockets if Redis stays unavailable this long. */
  REALTIME_REDIS_OUTAGE_CLOSE_MS: intFromEnv(kRealtimeLimits.redisOutageCloseMs),
  /** Connection-slot lease; a crashed node's slots free after this. */
  REALTIME_CONNECTION_LEASE_MS: intFromEnv(kRealtimeConnectionLeaseMs),
  REALTIME_DRAIN_BATCH_INTERVAL_MS: intFromEnv(200),
  /** How often usage counters go to Redis; a crash loses at most this much. */
  REALTIME_USAGE_FLUSH_MS: intFromEnv(10_000),
  /** How long a node trusts its read of today's usage for daily quotas. */
  REALTIME_QUOTA_CACHE_MS: intFromEnv(2_000),
  /** How often one node copies daily usage from Redis to Mongo. */
  REALTIME_USAGE_SYNC_MS: intFromEnv(60_000),
});

export type RealtimeNodeConfig = ReturnType<typeof getRealtimeNodeConfig>;

/**
 * Socket node settings. Needs only Mongo (keys and rules), Redis and these
 * values; no web-app secrets.
 */
export function getRealtimeNodeConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<{
    nodeId: string;
  }> = {}
) {
  const parsed = envSchema.parse(env);
  return {
    /** Unique per process start; used for leases and membership fencing. */
    nodeId: overrides.nodeId ?? `n_${uuidv7()}`,
    host: parsed.REALTIME_HOST,
    port: parsed.REALTIME_PORT,
    adminPort: parsed.REALTIME_ADMIN_PORT,
    trustProxy: parsed.REALTIME_TRUST_PROXY,
    trustedProxyHops: parsed.REALTIME_TRUSTED_PROXY_HOPS,
    idleTimeoutSec: parsed.REALTIME_IDLE_TIMEOUT_SEC,
    maxBackpressureBytes: parsed.REALTIME_MAX_BACKPRESSURE_BYTES,
    authTimeoutMs: kRealtimeLimits.authTimeoutMs as number,
    /** Connections close this long after token `exp` (clock-skew allowance). */
    tokenExpiryGraceMs: (kRealtimeLimits.clockSkewSec * 1000) as number,
    grantRecheckIntervalMs: kRealtimeLimits.grantRecheckIntervalMs as number,
    policyCacheTtlMs: kRealtimeLimits.policyCacheTtlMs as number,
    redisOutageCloseMs: parsed.REALTIME_REDIS_OUTAGE_CLOSE_MS,
    connectionLeaseMs: parsed.REALTIME_CONNECTION_LEASE_MS,
    usageFlushMs: parsed.REALTIME_USAGE_FLUSH_MS,
    usageSyncMs: parsed.REALTIME_USAGE_SYNC_MS,
    quotaCacheMs: parsed.REALTIME_QUOTA_CACHE_MS,
    /** Live messages held per joining member before it must resync. */
    joinBufferEnvelopes: kRealtimeLimits.maxJoinBufferEnvelopes as number,
    limits: {
      maxUnauthenticatedPerNode: parsed.REALTIME_MAX_UNAUTHENTICATED_PER_NODE,
      maxUnauthenticatedPerIp: parsed.REALTIME_MAX_UNAUTHENTICATED_PER_IP,
      upgradesPerIpPer10s: parsed.REALTIME_UPGRADES_PER_IP_PER_10S,
      maxConnectionsPerNode: parsed.REALTIME_MAX_CONNECTIONS_PER_NODE,
      maxConnectionsPerUser: parsed.REALTIME_MAX_CONNECTIONS_PER_USER,
      maxConnectionsPerProject: parsed.REALTIME_MAX_CONNECTIONS_PER_PROJECT,
      projectMessagesPerSec: parsed.REALTIME_PROJECT_MESSAGES_PER_SEC,
      userMessagesPerSec: parsed.REALTIME_USER_MESSAGES_PER_SEC,
      connectionBytesPerSec: parsed.REALTIME_CONNECTION_BYTES_PER_SEC,
      userBytesPerSec: parsed.REALTIME_USER_BYTES_PER_SEC,
      projectBytesPerSec: parsed.REALTIME_PROJECT_BYTES_PER_SEC,
    },
    drain: {
      batchSize: parsed.REALTIME_DRAIN_BATCH_SIZE,
      batchIntervalMs: parsed.REALTIME_DRAIN_BATCH_INTERVAL_MS,
    },
  };
}
