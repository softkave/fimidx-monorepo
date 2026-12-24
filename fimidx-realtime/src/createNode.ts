import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import { createRedisClient, waitForRedisReady } from "fimidx-core/db/fimidx.redis";
import { RealtimePolicyCache } from "fimidx-core/realtime/policyCache";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import { RealtimeRevocations } from "fimidx-core/realtime/revocations";
import { createStorageRealtimePolicyLoader } from "fimidx-core/serverHelpers/realtime/realtimePolicyLoader";
import { syncRealtimeUsageToStore } from "fimidx-core/serverHelpers/realtime/realtimeUsage";
import type { RealtimePolicyLoader } from "fimidx-core/realtime/policyCache";
import { getRealtimeNodeConfig, type RealtimeNodeConfig } from "./config.js";
import { createConsoleLogger, type RealtimeLogger } from "./logger.js";
import { RealtimeNode } from "./node.js";

export interface CreateRealtimeNodeOptions {
  env?: NodeJS.ProcessEnv;
  config?: Partial<RealtimeNodeConfig>;
  logger?: RealtimeLogger;
  policyLoader?: RealtimePolicyLoader;
}

/** Wires Redis, policy and revocations into a node. Call `start()` next. */
export async function createRealtimeNode(options: CreateRealtimeNodeOptions = {}) {
  const base = getRealtimeNodeConfig(options.env ?? process.env);
  const config: RealtimeNodeConfig = {
    ...base,
    ...options.config,
    limits: { ...base.limits, ...options.config?.limits },
    drain: { ...base.drain, ...options.config?.drain },
  };
  const { keyPrefix } = getRedisConfig();
  const logger = options.logger ?? createConsoleLogger({ service: "fimidx-realtime", nodeId: config.nodeId });

  // Fail fast rather than buffering commands while disconnected.
  const redis = createRedisClient({ name: `realtime-cmd-${config.nodeId}` });
  const subscriber = createRedisClient({
    name: `realtime-sub-${config.nodeId}`,
    // Subscribe commands issued during a reconnect are replayed by ioredis'
    // auto-resubscribe; regular commands never run on this connection.
    enableOfflineQueue: true,
  });
  await Promise.all([
    waitForRedisReady(redis, 10_000),
    waitForRedisReady(subscriber, 10_000),
  ]);

  const keys = new RealtimeRedisKeys(keyPrefix);
  const node = new RealtimeNode({
    config,
    redis,
    subscriber,
    keys,
    policy: new RealtimePolicyCache(
      options.policyLoader ?? createStorageRealtimePolicyLoader(),
      { ttlMs: config.policyCacheTtlMs }
    ),
    revocations: new RealtimeRevocations(redis, keys),
    logger,
    syncUsage: syncRealtimeUsageToStore,
  });

  return {
    node,
    redis,
    subscriber,
    keys,
    async close() {
      await node.stop();
      subscriber.disconnect();
      await redis.quit().catch(() => redis.disconnect());
    },
  };
}
