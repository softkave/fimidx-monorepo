import { Redis, type RedisOptions } from "ioredis";
import { getRedisConfig } from "../common/serviceConfig.js";

export interface CreateRedisClientOptions {
  url?: string;
  /** Used in connection names, logs and errors. */
  name: string;
  /**
   * When false (the default), commands issued while disconnected fail fast
   * instead of being buffered and replayed later. Realtime nodes must fail
   * closed rather than silently replay stale commands after a reconnect.
   */
  enableOfflineQueue?: boolean;
  options?: RedisOptions;
}

export function createRedisClient(params: CreateRedisClientOptions): Redis {
  const url = params.url ?? getRedisConfig().url;
  return new Redis(url, {
    connectionName: params.name,
    enableOfflineQueue: params.enableOfflineQueue ?? false,
    maxRetriesPerRequest: params.enableOfflineQueue ? 20 : 1,
    lazyConnect: false,
    retryStrategy: (times) => Math.min(50 * 2 ** Math.min(times, 6), 2_000),
    ...params.options,
  });
}

let sharedClient: Redis | null = null;

/**
 * Shared command client for request/response style callers (ixtb-nextjs API
 * routes, tests). Long-lived subscribers must create their own connection with
 * `createRedisClient` because a subscribed connection cannot run commands.
 */
export function getSharedRedisClient(): Redis {
  if (!sharedClient || sharedClient.status === "end") {
    sharedClient = createRedisClient({
      name: "fimidx-shared",
      enableOfflineQueue: true,
    });
  }

  return sharedClient;
}

export async function closeSharedRedisClient() {
  if (sharedClient) {
    const client = sharedClient;
    sharedClient = null;
    await client.quit().catch(() => client.disconnect());
  }
}

export async function waitForRedisReady(client: Redis, timeoutMs = 5_000) {
  if (client.status === "ready") {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Redis not ready after ${timeoutMs}ms`));
    }, timeoutMs);
    const onReady = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      clearTimeout(timer);
      client.off("ready", onReady);
    };
    client.on("ready", onReady);
  });
}
