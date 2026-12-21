import { randomUUID } from "node:crypto";
import http from "node:http";
import { getRedisConfig } from "fimidx-core/common/serviceConfig";
import { closeMongoConnection } from "fimidx-core/db/fimidx.mongo";
import { createRedisClient, waitForRedisReady } from "fimidx-core/db/fimidx.redis";
import { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import { getRealtimeWebhookTarget } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { createConsoleLogger } from "./logger.js";
import { RealtimeWebhookWorker } from "./webhooks/worker.js";

/**
 * Delivers realtime webhooks. Run one or more of these next to the socket
 * nodes; they share the work through a Redis consumer group. Needs Mongo
 * (rule targets) and Redis only.
 */
const consumer = `w_${randomUUID()}`;
const logger = createConsoleLogger({ service: "fimidx-realtime-webhooks", consumer });
const redis = createRedisClient({ name: `realtime-webhooks-${consumer}` });
await waitForRedisReady(redis, 10_000);

const worker = new RealtimeWebhookWorker({
  redis,
  keys: new RealtimeRedisKeys(getRedisConfig().keyPrefix),
  logger,
  consumer,
  allowPrivateHosts: process.env.REALTIME_WEBHOOK_ALLOW_PRIVATE === "true",
  loadTarget: (projectId, ruleId) => getRealtimeWebhookTarget({ projectId, ruleId }),
});

const admin = http.createServer((req, res) => {
  if (req.url === "/metrics") {
    res.setHeader("content-type", "text/plain; version=0.0.4");
    return res.end(worker.metrics.render());
  }

  res.statusCode = req.url === "/healthz" || req.url === "/readyz" ? 200 : 404;
  res.end(res.statusCode === 200 ? "ok" : "not found");
});
admin.listen(Number(process.env.REALTIME_WEBHOOK_ADMIN_PORT ?? 4143), "0.0.0.0");

worker.start();
logger.info("Webhook worker started");

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("Stopping", { signal });
  const force = setTimeout(() => process.exit(1), 30_000);
  force.unref();
  try {
    await worker.stop();
    admin.close();
    await redis.quit().catch(() => redis.disconnect());
    await closeMongoConnection();
  } finally {
    process.exit(0);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
