import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { kCallbackFimidxHeaders } from "fimidx-core/definitions/callback";
import type { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import {
  kRealtimeWebhookGroup,
  kRealtimeWebhookHeaders,
  parseWebhookEntry,
  type RealtimeWebhookBody,
  type RealtimeWebhookEntry,
} from "fimidx-core/realtime/webhooks";
import { signCallbackRequest } from "fimidx-core/serverHelpers/callback/callbackSignature";
import type { RealtimeWebhookTarget } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import type { RealtimeLogger } from "../logger.js";
import { RealtimeMetrics } from "../metrics.js";
import { postWebhook } from "./http.js";
import { WebhookBlockedError } from "./ssrf.js";

export interface RealtimeWebhookWorkerOptions {
  redis: Redis;
  keys: RealtimeRedisKeys;
  logger: RealtimeLogger;
  metrics?: RealtimeMetrics;
  /** Unique per worker process. */
  consumer: string;
  loadTarget(
    projectId: string,
    ruleId: string
  ): Promise<RealtimeWebhookTarget | null>;
  /** Entries read from Redis per tick. */
  batchSize?: number;
  maxEventsPerRequest?: number;
  maxBodyBytes?: number;
  /** Attempts before an entry is moved to the dead-letter stream. */
  maxAttempts?: number;
  backoffMs?: (attempt: number) => number;
  /** Delivered-but-unacknowledged entries are retaken after this long. */
  visibilityMs?: number;
  requestTimeoutMs?: number;
  /** Allow http and private addresses. Development and tests only. */
  allowPrivateHosts?: boolean;
  /** Webhook targets (URL and secret) are cached this long. */
  targetTtlMs?: number;
  concurrency?: number;
  pollMs?: number;
  now?: () => number;
  /** Test seam: runs after a request succeeded and before it is acknowledged. */
  beforeAck?: () => Promise<void>;
}

const kAttemptsTtlMs = 7 * 24 * 60 * 60 * 1000;
const kDeadMaxLen = 10_000;
const kLogMaxLen = 500;

interface PendingEntry {
  entry: RealtimeWebhookEntry;
  raw: string[];
}

export interface WebhookTickResult {
  /** Entries read, reclaimed or taken from the retry queue. */
  processed: number;
  delivered: number;
  retried: number;
  dead: number;
}

/**
 * Delivers webhook events from the Redis stream. At least once: an event is
 * acknowledged only after the receiver answered 2xx, so a crash between the
 * request and the acknowledgement means the next worker sends it again.
 * Receivers dedupe on `events[].id`, which is stable across retries.
 */
export class RealtimeWebhookWorker {
  private readonly batchSize: number;
  private readonly maxEvents: number;
  private readonly maxBodyBytes: number;
  private readonly maxAttempts: number;
  private readonly visibilityMs: number;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly pollMs: number;
  private readonly now: () => number;
  private readonly backoffMs: (attempt: number) => number;
  private readonly targets = new Map<
    string,
    { at: number; target: RealtimeWebhookTarget | null }
  >();
  private running: Promise<void> | null = null;
  private stopped = false;
  private groupReady = false;
  readonly metrics: RealtimeMetrics;

  constructor(private readonly options: RealtimeWebhookWorkerOptions) {
    this.batchSize = options.batchSize ?? 100;
    this.maxEvents = options.maxEventsPerRequest ?? 50;
    this.maxBodyBytes = options.maxBodyBytes ?? 512 * 1024;
    this.maxAttempts = options.maxAttempts ?? 8;
    this.visibilityMs = options.visibilityMs ?? 10 * 60 * 1000;
    this.timeoutMs = options.requestTimeoutMs ?? 10_000;
    this.concurrency = options.concurrency ?? 8;
    this.pollMs = options.pollMs ?? 250;
    this.now = options.now ?? Date.now;
    this.backoffMs =
      options.backoffMs ??
      ((attempt) => Math.min(1_000 * 2 ** (attempt - 1), 5 * 60 * 1000));
    this.metrics = options.metrics ?? new RealtimeMetrics();
  }

  async ensureGroup() {
    if (this.groupReady) return;
    try {
      await this.options.redis.xgroup(
        "CREATE",
        this.options.keys.webhookStream(),
        kRealtimeWebhookGroup,
        "0",
        "MKSTREAM"
      );
    } catch (error) {
      if (!String(error).includes("BUSYGROUP")) throw error;
    }

    this.groupReady = true;
  }

  start() {
    if (this.running) return;
    this.stopped = false;
    this.running = this.loop();
  }

  /** Stops after in-flight deliveries finish. */
  async stop() {
    this.stopped = true;
    await this.running;
    this.running = null;
  }

  private async loop() {
    let failures = 0;
    while (!this.stopped) {
      try {
        const result = await this.tick();
        failures = 0;
        if (result.processed === 0) await sleep(this.pollMs);
      } catch (error) {
        failures++;
        this.metrics.inc("realtime_webhook_worker_errors_total");
        this.options.logger.error("Webhook worker tick failed", { error });
        await sleep(Math.min(250 * 2 ** failures, 10_000));
      }
    }
  }

  /** One pass: reclaim stale entries, take due retries, read new events. */
  async tick(): Promise<WebhookTickResult> {
    try {
      return await this.tickOnce();
    } catch (error) {
      // The stream or group was removed (e.g. Redis restored from scratch).
      if (!String(error).includes("NOGROUP")) throw error;
      this.groupReady = false;
      return this.tickOnce();
    }
  }

  private async tickOnce(): Promise<WebhookTickResult> {
    await this.ensureGroup();
    const { redis, keys } = this.options;
    const stream = keys.webhookStream();
    const now = this.now();
    const pending = new Map<string, PendingEntry>();
    const orphans: string[] = [];

    const add = (id: string, fields: string[]) => {
      const entry = parseWebhookEntry(id, fields);
      if (entry) pending.set(id, { entry, raw: fields });
      else orphans.push(id);
    };

    const claimed = (await redis.xautoclaim(
      stream,
      kRealtimeWebhookGroup,
      this.options.consumer,
      this.visibilityMs,
      "0-0",
      "COUNT",
      this.batchSize
    )) as [string, [string, string[]][]];
    for (const [id, fields] of claimed[1] ?? []) {
      if (fields) add(id, fields);
    }

    const due = await redis.zrangebyscore(
      keys.webhookRetry(),
      "-inf",
      now,
      "LIMIT",
      0,
      this.batchSize
    );
    for (const id of due) {
      if (pending.has(id)) {
        await redis.zrem(keys.webhookRetry(), id);
        continue;
      }

      // Only the worker that removes it from the queue handles it.
      if ((await redis.zrem(keys.webhookRetry(), id)) !== 1) continue;
      const [found] = await redis.xrange(stream, id, id);
      if (found) add(found[0], found[1]);
      else orphans.push(id);
    }

    const fresh = (await redis.xreadgroup(
      "GROUP",
      kRealtimeWebhookGroup,
      this.options.consumer,
      "COUNT",
      this.batchSize,
      "STREAMS",
      stream,
      ">"
    )) as [string, [string, string[]][]][] | null;
    for (const [, items] of fresh ?? []) {
      for (const [id, fields] of items) add(id, fields);
    }

    if (orphans.length) await this.drop(orphans);
    const result: WebhookTickResult = {
      processed: pending.size + orphans.length,
      delivered: 0,
      retried: 0,
      dead: 0,
    };

    const groups = new Map<string, PendingEntry[]>();
    for (const item of pending.values()) {
      const key = `${item.entry.projectId}\n${item.entry.ruleId}`;
      const list = groups.get(key);
      if (list) list.push(item);
      else groups.set(key, [item]);
    }

    const queue = [...groups.values()];
    const workers = Array.from(
      { length: Math.min(this.concurrency, queue.length) },
      async () => {
        for (let group = queue.shift(); group; group = queue.shift()) {
          const outcome = await this.deliverGroup(group);
          result.delivered += outcome.delivered;
          result.retried += outcome.retried;
          result.dead += outcome.dead;
        }
      }
    );
    await Promise.all(workers);
    return result;
  }

  private async target(projectId: string, ruleId: string) {
    const key = `${projectId}\n${ruleId}`;
    const cached = this.targets.get(key);
    const ttl = this.options.targetTtlMs ?? 15_000;
    if (cached && this.now() - cached.at < ttl) return cached.target;
    const target = await this.options.loadTarget(projectId, ruleId);
    this.targets.set(key, { at: this.now(), target });
    if (this.targets.size > 5_000) this.targets.clear();
    return target;
  }

  private async deliverGroup(group: PendingEntry[]) {
    const outcome = { delivered: 0, retried: 0, dead: 0 };
    const first = group[0].entry;
    const target = await this.target(first.projectId, first.ruleId);
    if (!target) {
      // Rule deleted, URL removed or secret missing: nothing to deliver to.
      await this.drop(group.map((item) => item.entry.id));
      this.metrics.inc("realtime_webhook_events_total", { result: "no_target" }, group.length);
      return outcome;
    }

    group.sort((a, b) => compareStreamIds(a.entry.id, b.entry.id));
    for (const batch of this.batches(group)) {
      const result = await this.deliverBatch(batch, target);
      outcome.delivered += result.delivered;
      outcome.retried += result.retried;
      outcome.dead += result.dead;
    }

    return outcome;
  }

  private *batches(items: PendingEntry[]) {
    let batch: PendingEntry[] = [];
    let bytes = 0;
    for (const item of items) {
      const size = Buffer.byteLength(JSON.stringify(item.entry.data)) + 256;
      if (batch.length && (batch.length >= this.maxEvents || bytes + size > this.maxBodyBytes)) {
        yield batch;
        batch = [];
        bytes = 0;
      }

      batch.push(item);
      bytes += size;
    }

    if (batch.length) yield batch;
  }

  private async deliverBatch(batch: PendingEntry[], target: RealtimeWebhookTarget) {
    const { redis, keys, logger } = this.options;
    const ids = batch.map((item) => item.entry.id);
    const attempts = (await redis.hmget(keys.webhookAttempts(), ...ids)).map(
      (value) => Number(value ?? 0)
    );
    const attempt = Math.max(...attempts) + 1;
    const deliveryId = `dlv_${createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 32)}`;
    const body: RealtimeWebhookBody = {
      id: deliveryId,
      events: batch.map(({ entry }) => ({
        id: entry.id,
        type: entry.type,
        projectId: entry.projectId,
        room: entry.room,
        ts: entry.ts,
        data: entry.data,
      })),
    };
    const json = JSON.stringify(body);
    const timestamp = new Date(this.now()).toISOString();
    const signature = signCallbackRequest({
      signingSecret: target.secret,
      timestamp,
      method: "POST",
      url: target.url,
      body: json,
    });

    const started = Date.now();
    let status: number | null = null;
    let error: string | null = null;
    let blocked = false;
    try {
      const response = await postWebhook({
        url: target.url,
        body: json,
        timeoutMs: this.timeoutMs,
        allowPrivateHosts: this.options.allowPrivateHosts ?? false,
        headers: {
          "content-type": "application/json",
          "user-agent": "fimidx-realtime-webhooks/1",
          [kCallbackFimidxHeaders.timestamp]: timestamp,
          [kCallbackFimidxHeaders.signature]: signature,
          [kRealtimeWebhookHeaders.deliveryId]: deliveryId,
          [kRealtimeWebhookHeaders.attempt]: String(attempt),
        },
      });
      status = response.status;
      if (status < 200 || status >= 300) error = `HTTP ${status}`;
    } catch (caught) {
      blocked = caught instanceof WebhookBlockedError;
      error = caught instanceof Error ? caught.message : String(caught);
    }

    const durationMs = Date.now() - started;
    const first = batch[0].entry;
    await redis
      .xadd(
        keys.webhookLog(first.projectId),
        "MAXLEN",
        "~",
        kLogMaxLen,
        "*",
        "rule",
        first.ruleId,
        "delivery",
        deliveryId,
        "attempt",
        String(attempt),
        "events",
        String(batch.length),
        "status",
        String(status ?? ""),
        "ms",
        String(durationMs),
        "error",
        error ?? ""
      )
      .catch(() => {});

    if (!error) {
      await this.options.beforeAck?.();
      await this.finish(ids);
      this.metrics.inc("realtime_webhook_events_total", { result: "delivered" }, batch.length);
      this.metrics.inc("realtime_webhook_deliveries_total", { result: "ok" });
      return { delivered: batch.length, retried: 0, dead: 0 };
    }

    logger.warn("Webhook delivery failed", {
      ruleId: first.ruleId,
      deliveryId,
      attempt,
      status,
      error,
      blocked,
    });
    this.metrics.inc("realtime_webhook_deliveries_total", { result: blocked ? "blocked" : "failed" });
    let retried = 0;
    let dead = 0;
    for (const item of batch) {
      const count = blocked
        ? this.maxAttempts
        : Number(await redis.hincrby(keys.webhookAttempts(), item.entry.id, 1));
      if (count >= this.maxAttempts) {
        await this.bury(item, error);
        dead++;
      } else {
        await redis.zadd(
          keys.webhookRetry(),
          this.now() + this.backoffMs(count),
          item.entry.id
        );
        retried++;
      }
    }

    await redis.pexpire(keys.webhookAttempts(), kAttemptsTtlMs).catch(() => {});
    this.metrics.inc("realtime_webhook_events_total", { result: "retry" }, retried);
    this.metrics.inc("realtime_webhook_events_total", { result: "dead" }, dead);
    return { delivered: 0, retried, dead };
  }

  /** Acknowledges delivered (or abandoned) entries and clears their state. */
  private async finish(ids: string[]) {
    const { redis, keys } = this.options;
    await redis
      .multi()
      .xack(keys.webhookStream(), kRealtimeWebhookGroup, ...ids)
      .hdel(keys.webhookAttempts(), ...ids)
      .zrem(keys.webhookRetry(), ...ids)
      .exec();
  }

  private async drop(ids: string[]) {
    await this.finish(ids);
  }

  private async bury(item: PendingEntry, reason: string) {
    const { redis, keys } = this.options;
    await redis.xadd(
      keys.webhookDead(),
      "MAXLEN",
      "~",
      kDeadMaxLen,
      "*",
      ...item.raw,
      "orig",
      item.entry.id,
      "reason",
      reason
    );
    await this.finish([item.entry.id]);
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compareStreamIds(a: string, b: string) {
  const [am, as = "0"] = a.split("-");
  const [bm, bs = "0"] = b.split("-");
  if (am !== bm) return BigInt(am) < BigInt(bm) ? -1 : 1;
  return Number(as) - Number(bs);
}
