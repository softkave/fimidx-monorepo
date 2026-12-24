import { v7 as uuidv7 } from "uuid";
import type { Redis } from "ioredis";
import uWS from "uWebSockets.js";
import {
  type IRealtimeTokenClaims,
  kRealtimeCloseCodes,
  kRealtimeLimits,
  kRealtimeProtocol,
} from "fimidx-core/definitions/realtime";
import {
  kRealtimeErrorCodes,
  type RealtimeClientFrame,
  type RealtimeErrorCode,
  type RealtimeServerFrame,
} from "fimidx-core/definitions/realtimeProtocol";
import { evaluateConnectionAccess } from "fimidx-core/realtime/access";
import {
  authorizeRoomOp,
  isOriginAllowedForAnyKey,
  isOriginAllowedForKey,
  type RealtimeRoomDenyReason,
} from "fimidx-core/realtime/authorize";
import {
  decodeBinaryFrame,
  decodeClientFrame,
  encodeServerFrame,
  makeErrorFrame,
  payloadByteLength,
} from "fimidx-core/realtime/codec";
import {
  decodeControlMessage,
  type IRealtimeControlMessage,
} from "fimidx-core/realtime/control";
import {
  acquireRealtimeConnectionSlotCount,
  consumeRealtimeRates,
  LocalTokenBucket,
  releaseRealtimeConnectionSlot,
  renewRealtimeConnectionSlots,
} from "fimidx-core/realtime/limits";
import {
  wantsClientEventWebhook,
  webhookMembershipFor,
  type RealtimeWebhookMembership,
} from "fimidx-core/realtime/webhooks";
import {
  historyFrame,
  readRealtimeHistory,
  readRealtimeReplay,
  type RealtimeHistoryItem,
} from "fimidx-core/realtime/history";
import { RealtimeMembershipRegistry } from "fimidx-core/realtime/membership";
import {
  presenceDiffFromEnvelope,
  readRealtimePresence,
  setRealtimePresence,
  type RealtimePresenceMember,
} from "fimidx-core/realtime/presence";
import type { RealtimePolicyCache } from "fimidx-core/realtime/policyCache";
import {
  decodeRoomEnvelope,
  getRoomWatermark,
  publishToRoom,
  RealtimePublishConflictError,
  RealtimePublishUncertainError,
  type RealtimeRoomEnvelope,
} from "fimidx-core/realtime/publish";
import type { RealtimeRedisKeys } from "fimidx-core/realtime/redisKeys";
import {
  isRoomRevoked,
  type RealtimeRevocations,
} from "fimidx-core/realtime/revocations";
import { RealtimeQuotaGuard } from "fimidx-core/realtime/quota";
import { matchRoomPattern } from "fimidx-core/realtime/rooms";
import {
  assertRefreshKeepsIdentity,
  RealtimeAuthError,
  verifyRealtimeToken,
} from "fimidx-core/realtime/token";
import {
  flushRealtimeUsage,
  RealtimeUsageMeter,
} from "fimidx-core/realtime/usage";
import type { IRealtimeQuota } from "fimidx-core/definitions/realtime";
import { clientIpFromForwardedFor } from "./clientIp.js";
import type { RealtimeNodeConfig } from "./config.js";
import { createSampler, type RealtimeLogger } from "./logger.js";
import { RealtimeMetrics } from "./metrics.js";

interface Membership {
  room: string;
  key: string;
  index: number;
  epoch: string;
  /** Envelopes received between subscribe and the watermark read. */
  buffer: RealtimeRoomEnvelope[] | null;
  /** The buffer filled up and dropped envelopes; the member must resync. */
  bufferOverflow?: boolean;
  /** Rule pattern, for per-rule publish buckets. */
  pattern: string;
  /** Set once the membership has left, so a late Redis join is undone. */
  removed?: boolean;
  /** The token and rule allow presence here: diffs are delivered and it's announced. */
  presence: boolean;
  /** Webhook events this membership's join and leave produce. */
  webhook?: RealtimeWebhookMembership;
  /** Last state this connection set, restored if Redis loses its presence. */
  presenceState?: Record<string, unknown>;
}

interface Identity {
  claims: IRealtimeTokenClaims;
  kid: string;
  expiresAt: number;
}

interface Connection {
  id: string;
  ws?: uWS.WebSocket<UserData>;
  ip: string;
  origin: string | null;
  state: "pending" | "authenticating" | "authenticated" | "closed";
  authTimer?: NodeJS.Timeout;
  expiryTimer?: NodeJS.Timeout;
  identity?: Identity;
  rooms: Map<string, Membership>;
  nextIndex: number;
  publishBuckets: Map<string, LocalTokenBucket>;
  presenceBucket?: LocalTokenBucket;
  historyBucket?: LocalTokenBucket;
  bytesBucket: LocalTokenBucket;
  /** Rate-limit errors for dropped inbound frames are throttled to one per second. */
  lastBytesErrorAt: number;
  /** Serializes async frame handling so ops apply in arrival order. */
  queue: Promise<void>;
  queued: number;
  holdsUnauthenticatedSlot: boolean;
  slots: { scope: string; id: string }[];
}

interface UserData {
  conn: Connection;
}

interface LocalRoom {
  projectId: string;
  room: string;
  channel: string;
  members: Set<Membership & { conn: Connection }>;
}

export interface RealtimeNodeDeps {
  config: RealtimeNodeConfig;
  /** Command connection (no offline queue). */
  redis: Redis;
  /** Dedicated Pub/Sub connection. */
  subscriber: Redis;
  keys: RealtimeRedisKeys;
  policy: RealtimePolicyCache;
  revocations: RealtimeRevocations;
  logger: RealtimeLogger;
  metrics?: RealtimeMetrics;
  /** Copies daily usage from Redis to durable storage. */
  syncUsage?: (params: {
    ctx: { redis: Redis; keys: RealtimeRedisKeys };
    sinceMs: number;
    lockMs?: number;
  }) => Promise<number>;
}

const kMaxQueuedFramesPerConnection = 64;

/** One uWS process: sockets in, Redis Pub/Sub for fan-out. */
export class RealtimeNode {
  readonly metrics: RealtimeMetrics;
  private readonly config: RealtimeNodeConfig;
  private readonly redis: Redis;
  private readonly subscriber: Redis;
  private readonly keys: RealtimeRedisKeys;
  private readonly policy: RealtimePolicyCache;
  private readonly revocations: RealtimeRevocations;
  private readonly logger: RealtimeLogger;
  private readonly sample = createSampler(20);
  private readonly ctx: { redis: Redis; keys: RealtimeRedisKeys };
  private readonly membership: RealtimeMembershipRegistry;
  /** A membership write failed; reconcile on the next lease renewal. */
  private membershipDirty = false;
  readonly usage = new RealtimeUsageMeter();
  private readonly quotaGuard: RealtimeQuotaGuard;
  private readonly syncUsageDeps?: RealtimeNodeDeps["syncUsage"];

  private app?: uWS.TemplatedApp;
  private adminApp?: uWS.TemplatedApp;
  private listenSocket?: uWS.us_listen_socket;
  private adminListenSocket?: uWS.us_listen_socket;
  private timers: NodeJS.Timeout[] = [];

  private readonly connections = new Map<string, Connection>();
  private readonly connectionsByProject = new Map<string, Set<Connection>>();
  private readonly localRooms = new Map<string, LocalRoom>();
  private readonly unauthenticatedByIp = new Map<string, number>();
  private unauthenticated = 0;
  private readonly upgradesByIp = new Map<string, number>();

  private draining = false;
  private stopped = false;
  private redisHealthy = false;
  private controlSubscribed = false;
  private outageTimer?: NodeJS.Timeout;
  private everHealthy = false;
  private redisRttMs = 0;

  port = 0;
  adminPort = 0;

  constructor(deps: RealtimeNodeDeps) {
    this.config = deps.config;
    this.redis = deps.redis;
    this.subscriber = deps.subscriber;
    this.keys = deps.keys;
    this.policy = deps.policy;
    this.revocations = deps.revocations;
    this.logger = deps.logger;
    this.metrics = deps.metrics ?? new RealtimeMetrics();
    this.ctx = { redis: deps.redis, keys: deps.keys };
    this.syncUsageDeps = deps.syncUsage;
    this.quotaGuard = new RealtimeQuotaGuard(this.ctx, {
      cacheMs: deps.config.quotaCacheMs,
      pending: (projectId, day) => this.usage.peek(projectId, day),
    });
    this.membership = new RealtimeMembershipRegistry(
      deps.redis,
      deps.keys,
      deps.config.nodeId,
      deps.config.connectionLeaseMs
    );
    this.metrics.gauge("realtime_connections", "Open connections", () =>
      this.connections.size
    );
    this.metrics.gauge(
      "realtime_unauthenticated_connections",
      "Connections awaiting auth",
      () => this.unauthenticated
    );
    this.metrics.gauge("realtime_local_rooms", "Rooms with local members", () =>
      this.localRooms.size
    );
    this.metrics.gauge("realtime_ready", "1 when accepting traffic", () =>
      this.isReady() ? 1 : 0
    );
    this.metrics.gauge("realtime_redis_rtt_seconds", "Last Redis PING round trip", () =>
      this.redisRttMs / 1000
    );
  }

  get nodeId() {
    return this.config.nodeId;
  }

  isReady() {
    return !this.draining && this.redisHealthy && this.controlSubscribed;
  }

  // --- Lifecycle ---

  async start() {
    this.watchRedis();
    this.subscriber.on("message", (channel: string, message: string) =>
      this.onRedisMessage(channel, message)
    );
    await this.subscriber.subscribe(this.keys.controlChannel());
    await this.membership.register();
    this.controlSubscribed = true;
    this.updateRedisHealth();

    this.app = uWS.App().ws<UserData>("/*", {
      compression: uWS.DISABLED,
      maxPayloadLength: kRealtimeLimits.maxFrameBytes,
      idleTimeout: this.config.idleTimeoutSec,
      sendPingsAutomatically: true,
      maxBackpressure: this.config.maxBackpressureBytes,
      closeOnBackpressureLimit: true,
      upgrade: (res, req, context) => this.onUpgrade(res, req, context),
      open: (ws) => this.onOpen(ws),
      message: (ws, message, isBinary) => this.onMessage(ws, message, isBinary),
      drain: () => this.metrics.inc("realtime_backpressure_drains_total"),
      close: (ws, code) => this.onClose(ws, code),
    });
    this.app.any("/*", (res) => {
      res.writeStatus("426 Upgrade Required").end("WebSocket only");
    });
    this.listenSocket = await listen(this.app, this.config.host, this.config.port);
    this.port = uWS.us_socket_local_port(this.listenSocket);

    this.adminApp = uWS
      .App()
      .get("/livez", (res) => {
        res.writeStatus("200 OK").end("ok");
      })
      .get("/readyz", (res) => {
        const ready = this.isReady();
        res
          .writeStatus(ready ? "200 OK" : "503 Service Unavailable")
          .end(ready ? "ready" : this.draining ? "draining" : "not ready");
      })
      .get("/metrics", (res) => {
        res
          .writeHeader("Content-Type", "text/plain; version=0.0.4")
          .end(this.metrics.render());
      })
      .any("/*", (res) => {
        res.writeStatus("404 Not Found").end();
      });
    this.adminListenSocket = await listen(
      this.adminApp,
      this.config.host,
      this.config.adminPort
    );
    this.adminPort = uWS.us_socket_local_port(this.adminListenSocket);

    this.timers.push(
      setInterval(() => this.recheckAll("interval"), this.config.grantRecheckIntervalMs),
      setInterval(() => void this.renewSlots(), this.config.connectionLeaseMs / 3),
      setInterval(
        () => void this.maintainMembership(),
        this.config.connectionLeaseMs / 3
      ),
      setInterval(() => void this.pingRedis(), 5_000),
      setInterval(() => this.upgradesByIp.clear(), 10_000),
      setInterval(() => void this.flushUsage(), this.config.usageFlushMs),
      setInterval(() => void this.syncUsage(), this.config.usageSyncMs)
    );
    for (const timer of this.timers) timer.unref();

    this.logger.info("Realtime node listening", {
      nodeId: this.nodeId,
      port: this.port,
      adminPort: this.adminPort,
    });
  }

  /**
   * Graceful shutdown: become unready, stop accepting, close sockets with
   * 1012 in jittered batches, then release Redis state.
   */
  async drain() {
    if (this.draining) return;
    this.draining = true;
    if (this.listenSocket) {
      uWS.us_listen_socket_close(this.listenSocket);
      this.listenSocket = undefined;
    }

    const all = [...this.connections.values()];
    const { batchSize, batchIntervalMs } = this.config.drain;
    for (let i = 0; i < all.length; i += batchSize) {
      for (const conn of all.slice(i, i + batchSize)) {
        this.closeConnection(conn, kRealtimeCloseCodes.serviceRestart, "server restarting");
      }

      if (i + batchSize < all.length) {
        await sleep(batchIntervalMs / 2 + Math.random() * batchIntervalMs);
      }
    }

    await this.renewSlots().catch(() => {});
    await this.membership.release().catch(() => {});
    await this.flushUsage();
  }

  async stop() {
    await this.drain();
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await this.flushUsage();
    await this.syncUsage({ force: true });
    if (this.outageTimer) clearTimeout(this.outageTimer);
    if (this.adminListenSocket) {
      uWS.us_listen_socket_close(this.adminListenSocket);
      this.adminListenSocket = undefined;
    }

    this.app?.close();
    this.adminApp?.close();
    this.metrics.close();
  }

  // --- Usage ---

  private async flushUsage() {
    const deltas = this.usage.take();
    if (!deltas.length) return;
    const { unflushed, error } = await flushRealtimeUsage(this.ctx, deltas);
    if (unflushed.length) {
      this.usage.restore(unflushed);
      this.metrics.inc("realtime_usage_flush_failures_total");
      if (this.sample("usage-flush")) {
        this.logger.warn("Realtime usage flush failed", { error });
      }
    }
  }

  private async syncUsage(options: { force?: boolean } = {}) {
    if (!this.syncUsageDeps || this.redis.status !== "ready") return;
    try {
      await this.syncUsageDeps({
        ctx: this.ctx,
        // Yesterday too, for the minutes after midnight.
        sinceMs: Date.now() - 2 * 24 * 60 * 60 * 1000,
        // One node per interval; a stopping node syncs its last flush anyway.
        lockMs: options.force ? undefined : this.config.usageSyncMs / 2,
      });
    } catch (error) {
      this.metrics.inc("realtime_usage_sync_failures_total");
      if (this.sample("usage-sync")) {
        this.logger.warn("Realtime usage sync failed", { error });
      }
    }
  }

  // --- Redis health ---

  private async pingRedis() {
    if (this.redis.status !== "ready") return;
    const started = performance.now();
    try {
      await this.redis.ping();
      this.redisRttMs = performance.now() - started;
    } catch {
      this.metrics.inc("realtime_redis_ping_failures_total");
    }
  }

  private watchRedis() {
    for (const client of [this.redis, this.subscriber]) {
      client.on("ready", () => this.updateRedisHealth());
      client.on("close", () => this.updateRedisHealth());
      client.on("end", () => this.updateRedisHealth());
      client.on("reconnecting", () => this.updateRedisHealth());
      client.on("error", (error) => {
        if (this.sample("redis-error")) {
          this.logger.warn("Redis error", { error });
        }
      });
    }
  }

  private updateRedisHealth() {
    if (this.stopped) return;
    const healthy =
      this.redis.status === "ready" && this.subscriber.status === "ready";
    if (healthy === this.redisHealthy) return;
    this.redisHealthy = healthy;

    if (!healthy) {
      this.metrics.inc("realtime_redis_outages_total");
      this.logger.warn("Redis unhealthy; failing closed", { nodeId: this.nodeId });
      this.outageTimer ??= setTimeout(() => {
        this.outageTimer = undefined;
        if (!this.redisHealthy) {
          for (const conn of [...this.connections.values()]) {
            this.closeConnection(conn, kRealtimeCloseCodes.serviceRestart, "redis unavailable");
          }
        }
      }, this.config.redisOutageCloseMs);
      return;
    }

    if (this.outageTimer) {
      clearTimeout(this.outageTimer);
      this.outageTimer = undefined;
    }

    if (this.everHealthy) {
      // Missed invalidations and messages: drop cached policy, recheck every
      // connection and ask members to reconcile their rooms.
      this.logger.info("Redis recovered; revalidating", { nodeId: this.nodeId });
      this.policy.clear();
      this.recheckAll("redis-recovered");
      this.membershipDirty = true;
      void this.maintainMembership();
      for (const local of this.localRooms.values()) {
        for (const member of local.members) {
          this.send(member.conn, {
            op: "resync_required",
            room: member.room,
            reason: "redis-recovered",
          });
        }
      }
    }

    this.everHealthy = true;
  }

  // --- Upgrade and auth ---

  private onUpgrade(
    res: uWS.HttpResponse,
    req: uWS.HttpRequest,
    context: uWS.us_socket_context_t
  ) {
    const key = req.getHeader("sec-websocket-key");
    const protocols = req.getHeader("sec-websocket-protocol");
    const extensions = req.getHeader("sec-websocket-extensions");
    const origin = req.getHeader("origin") || null;
    const forwarded = this.config.trustProxy
      ? clientIpFromForwardedFor(
          req.getHeader("x-forwarded-for"),
          this.config.trustedProxyHops
        )
      : undefined;
    const ip = forwarded || Buffer.from(res.getRemoteAddressAsText()).toString();
    const pid = req.getQuery("pid");
    let aborted = false;
    res.onAborted(() => {
      aborted = true;
    });

    const reject = (status: string, reason: string) => {
      this.metrics.inc("realtime_upgrade_rejections_total", { reason });
      if (!aborted) res.cork(() => res.writeStatus(status).end(reason));
    };

    if (!this.isReady()) return reject("503 Service Unavailable", "not_ready");
    if (
      !protocols
        .split(",")
        .map((p) => p.trim())
        .includes(kRealtimeProtocol)
    ) {
      return reject("400 Bad Request", "subprotocol");
    }

    const upgrades = (this.upgradesByIp.get(ip) ?? 0) + 1;
    this.upgradesByIp.set(ip, upgrades);
    if (upgrades > this.config.limits.upgradesPerIpPer10s) {
      return reject("429 Too Many Requests", "upgrade_rate");
    }

    const { limits } = this.config;
    if (this.connections.size >= limits.maxConnectionsPerNode) {
      return reject("503 Service Unavailable", "node_full");
    }

    if (
      this.unauthenticated >= limits.maxUnauthenticatedPerNode ||
      (this.unauthenticatedByIp.get(ip) ?? 0) >= limits.maxUnauthenticatedPerIp
    ) {
      return reject("429 Too Many Requests", "unauthenticated_limit");
    }

    const conn: Connection = {
      id: `c_${uuidv7()}`,
      ip,
      origin,
      state: "pending",
      rooms: new Map(),
      nextIndex: 0,
      publishBuckets: new Map(),
      bytesBucket: new LocalTokenBucket(
        limits.connectionBytesPerSec,
        limits.connectionBytesPerSec * 2
      ),
      lastBytesErrorAt: 0,
      queue: Promise.resolve(),
      queued: 0,
      holdsUnauthenticatedSlot: true,
      slots: [],
    };
    this.unauthenticated++;
    this.unauthenticatedByIp.set(ip, (this.unauthenticatedByIp.get(ip) ?? 0) + 1);

    const upgrade = () => {
      if (aborted) {
        this.releaseUnauthenticated(conn);
        return;
      }

      res.cork(() =>
        res.upgrade<UserData>({ conn }, key, kRealtimeProtocol, extensions, context)
      );
    };

    if (!pid) return upgrade();

    // Pre-auth origin check when the project is known.
    this.policy
      .getActiveKeys(pid)
      .then((keys) => {
        if (!isOriginAllowedForAnyKey(keys, origin)) {
          this.releaseUnauthenticated(conn);
          return reject("403 Forbidden", "origin");
        }

        upgrade();
      })
      .catch(() => {
        this.releaseUnauthenticated(conn);
        reject("503 Service Unavailable", "policy_unavailable");
      });
  }

  private releaseUnauthenticated(conn: Connection) {
    if (!conn.holdsUnauthenticatedSlot) return;
    conn.holdsUnauthenticatedSlot = false;
    this.unauthenticated--;
    const count = (this.unauthenticatedByIp.get(conn.ip) ?? 1) - 1;
    if (count <= 0) this.unauthenticatedByIp.delete(conn.ip);
    else this.unauthenticatedByIp.set(conn.ip, count);
  }

  private onOpen(ws: uWS.WebSocket<UserData>) {
    const { conn } = ws.getUserData();
    conn.ws = ws;
    this.connections.set(conn.id, conn);
    this.metrics.inc("realtime_connections_opened_total");
    conn.authTimer = setTimeout(() => {
      if (conn.state === "pending" || conn.state === "authenticating") {
        this.metrics.inc("realtime_auth_failures_total", { reason: "timeout" });
        this.closeConnection(conn, kRealtimeCloseCodes.authTimeout, "auth timeout");
      }
    }, this.config.authTimeoutMs);
  }

  private onMessage(
    ws: uWS.WebSocket<UserData>,
    message: ArrayBuffer,
    isBinary: boolean
  ) {
    const { conn } = ws.getUserData();
    if (conn.state === "closed") return;
    this.metrics.inc("realtime_messages_in_total");
    this.metrics.inc("realtime_bytes_in_total", {}, message.byteLength);

    if (conn.state !== "authenticated") {
      if (conn.state === "authenticating" || isBinary) {
        return this.closeConnection(conn, kRealtimeCloseCodes.protocolError, "authenticate first");
      }

      // Decoding copies out of the uWS buffer before any await.
      const decoded = decodeClientFrame(message, {
        maxBytes: kRealtimeLimits.authFrameMaxBytes,
      });
      if (!decoded.ok) {
        this.metrics.inc("realtime_auth_failures_total", { reason: decoded.code });
        return this.closeConnection(
          conn,
          decoded.code === "payload_too_large"
            ? kRealtimeCloseCodes.payloadTooLarge
            : kRealtimeCloseCodes.protocolError,
          decoded.code
        );
      }

      if (decoded.frame.op !== "auth") {
        return this.closeConnection(conn, kRealtimeCloseCodes.protocolError, "authenticate first");
      }

      conn.state = "authenticating";
      void this.authenticate(conn, decoded.frame.token);
      return;
    }

    const pid = conn.identity?.claims.pid;
    if (pid) {
      this.usage.add(pid, "messagesIn", 1);
      this.usage.add(pid, "bytesIn", message.byteLength);
    }

    const bytes = conn.bytesBucket.consume(message.byteLength);
    if (!bytes.allowed) {
      this.metrics.inc("realtime_rate_limited_total", { scope: "connection_bytes" });
      const now = Date.now();
      if (now - conn.lastBytesErrorAt < 1_000) return;
      conn.lastBytesErrorAt = now;
      return this.send(conn, makeErrorFrame({
        code: kRealtimeErrorCodes.rateLimited,
        message: "Too many bytes per second",
        retryAfterMs: bytes.retryAfterMs,
      }));
    }

    if (isBinary) {
      // Binary routing (Yjs) arrives in phase 4; validate and reject for now.
      const decoded = decodeBinaryFrame(message);
      return this.send(conn, makeErrorFrame({
        code: decoded.ok ? kRealtimeErrorCodes.forbidden : decoded.code,
        message: decoded.ok ? "Binary frames are not enabled" : decoded.message,
      }));
    }

    const decoded = decodeClientFrame(message);
    if (!decoded.ok) {
      return this.send(conn, makeErrorFrame({
        code: decoded.code,
        message: decoded.message,
        id: decoded.id,
      }));
    }

    const frame = decoded.frame;
    if (frame.op === "auth") {
      return this.closeConnection(conn, kRealtimeCloseCodes.protocolError, "already authenticated");
    }

    if (conn.queued >= kMaxQueuedFramesPerConnection) {
      this.metrics.inc("realtime_rate_limited_total", { scope: "queue" });
      return this.closeConnection(conn, kRealtimeCloseCodes.rateLimited, "too many pending requests");
    }

    conn.queued++;
    conn.queue = conn.queue
      .then(() => this.handleFrame(conn, frame))
      .catch((error) => {
        this.logger.error("Frame handler failed", { error, op: frame.op });
        if ("id" in frame && frame.id) {
          this.send(conn, makeErrorFrame({
            code: kRealtimeErrorCodes.unavailable,
            message: "Internal error",
            id: frame.id,
          }));
        }
      })
      .finally(() => {
        conn.queued--;
      });
  }

  private async authenticate(conn: Connection, token: string) {
    let identity: Identity;
    try {
      identity = await this.verify(conn, token);
    } catch (error) {
      const code = error instanceof RealtimeAuthError ? error.closeCode : kRealtimeCloseCodes.serviceRestart;
      const reason = error instanceof RealtimeAuthError ? error.code : "unavailable";
      this.metrics.inc("realtime_auth_failures_total", { reason });
      if (this.sample("auth-failure")) {
        this.logger.info("Realtime auth failed", { reason, connectionId: conn.id });
      }

      return this.closeConnection(conn, code, reason);
    }

    if (conn.state === "closed") return;

    const { claims } = identity;
    const { limits } = this.config;
    let quota: IRealtimeQuota;
    try {
      quota = await this.policy.getQuota(claims.pid);
      const daily = await this.quotaGuard.checkConnection(claims.pid, quota);
      if (!daily.ok) {
        this.metrics.inc("realtime_quota_denials_total", { kind: "daily_connection_minutes" });
        return this.closeConnection(conn, kRealtimeCloseCodes.rateLimited, "quota exceeded");
      }
    } catch {
      return this.closeConnection(conn, kRealtimeCloseCodes.serviceRestart, "unavailable");
    }

    if (isClosed(conn)) return;
    const slots = [
      { scope: "user", id: `${claims.pid}:${claims.sub}`, limit: limits.maxConnectionsPerUser },
      { scope: "project", id: claims.pid, limit: quota.maxConnections ?? limits.maxConnectionsPerProject },
    ];
    let projectConnections = 0;
    for (const slot of slots) {
      let held = 0;
      try {
        held = await acquireRealtimeConnectionSlotCount(this.ctx, {
          ...slot,
          connectionId: conn.id,
          leaseMs: this.config.connectionLeaseMs,
        });
      } catch {
        return this.closeConnection(conn, kRealtimeCloseCodes.serviceRestart, "unavailable");
      }

      if (slot.scope === "project") projectConnections = held;
      if (!held) {
        this.metrics.inc("realtime_rate_limited_total", { scope: `${slot.scope}_connections` });
        if (slot.scope === "project" && quota.maxConnections !== null) {
          this.metrics.inc("realtime_quota_denials_total", { kind: "max_connections" });
        }
        return this.closeConnection(conn, kRealtimeCloseCodes.rateLimited, `${slot.scope} connection limit`);
      }

      conn.slots.push({ scope: slot.scope, id: slot.id });
      if (isClosed(conn)) {
        return void this.releaseSlots(conn);
      }
    }

    clearTimeout(conn.authTimer);
    this.releaseUnauthenticated(conn);
    conn.state = "authenticated";
    this.setIdentity(conn, identity);
    let projectConns = this.connectionsByProject.get(claims.pid);
    if (!projectConns) {
      projectConns = new Set();
      this.connectionsByProject.set(claims.pid, projectConns);
    }

    projectConns.add(conn);
    this.usage.connectionOpened(claims.pid);
    this.usage.observeConnections(claims.pid, projectConnections);
    this.metrics.inc("realtime_auth_success_total");
    this.send(conn, {
      op: "authenticated",
      connectionId: conn.id,
      expiresAt: identity.expiresAt,
    });
  }

  /** Full verification: signature, claims, origin and revocations. */
  private async verify(conn: Connection, token: string): Promise<Identity> {
    if (!this.isReady()) {
      throw new RealtimeAuthError("unavailable", "Not ready");
    }

    const verified = await verifyRealtimeToken({
      token,
      getActiveKey: (pid, kid) => this.policy.getActiveKey(pid, kid),
    });
    if (!isOriginAllowedForKey(verified.key, conn.origin)) {
      throw new RealtimeAuthError("forbidden", "Origin not allowed");
    }

    let revoked;
    try {
      revoked = await this.revocations.check({
        projectId: verified.claims.pid,
        jti: verified.claims.jti,
        sub: verified.claims.sub,
        iat: verified.claims.iat,
      });
    } catch {
      throw new RealtimeAuthError("unavailable", "Revocations unavailable");
    }

    if (revoked.connection) {
      throw new RealtimeAuthError("forbidden", "Token revoked");
    }

    return {
      claims: verified.claims,
      kid: verified.key.kid,
      expiresAt: verified.expiresAt,
    };
  }

  private setIdentity(conn: Connection, identity: Identity) {
    conn.identity = identity;
    clearTimeout(conn.expiryTimer);
    const closeAt = identity.expiresAt + this.config.tokenExpiryGraceMs;
    conn.expiryTimer = setTimeout(() => {
      this.metrics.inc("realtime_token_expirations_total");
      this.closeConnection(conn, kRealtimeCloseCodes.tokenExpired, "token expired");
    }, Math.max(0, closeAt - Date.now()));
  }

  // --- Frames ---

  private async handleFrame(
    conn: Connection,
    frame: Exclude<RealtimeClientFrame, { op: "auth" }>
  ) {
    if (conn.state !== "authenticated") return;
    if (!this.isReady()) {
      if ("id" in frame && frame.id) {
        this.send(conn, makeErrorFrame({
          code: kRealtimeErrorCodes.unavailable,
          message: "Temporarily unavailable",
          id: frame.id,
        }));
      }
      return;
    }

    switch (frame.op) {
      case "join":
        return this.join(conn, frame);
      case "leave":
        return this.leave(conn, frame.room, frame.id);
      case "publish":
        return this.publish(conn, frame);
      case "auth.refresh":
        return this.refresh(conn, frame);
      case "presence.set":
        return this.setPresence(conn, frame);
      case "history":
        return this.readHistory(conn, frame);
    }
  }

  private async join(
    conn: Connection,
    frame: Extract<RealtimeClientFrame, { op: "join" }>
  ) {
    const identity = conn.identity!;
    const { pid } = identity.claims;
    const existing = conn.rooms.get(frame.room);
    if (existing) {
      const wm = await getRoomWatermark(this.ctx, pid, frame.room);
      return this.send(conn, {
        op: "joined",
        id: frame.id,
        room: frame.room,
        roomIndex: existing.index,
        epoch: existing.epoch,
        seq: wm.seq,
        ...(existing.presence
          ? { presence: await readRealtimePresence(this.ctx, pid, frame.room) }
          : {}),
      });
    }

    if (conn.rooms.size >= kRealtimeLimits.maxRoomsPerConnection) {
      return this.sendError(conn, kRealtimeErrorCodes.roomLimit, "Too many rooms", frame.id, frame.room);
    }

    const rules = await this.policy.getRules(pid);
    const decision = authorizeRoomOp({
      rules,
      grants: identity.claims.grants,
      room: frame.room,
      op: "subscribe",
      origin: conn.origin,
    });
    if (!decision.ok) {
      return this.sendDenied(conn, decision.reason, frame.id, frame.room);
    }

    const revoked = await this.revocations.check({
      projectId: pid,
      jti: identity.claims.jti,
      sub: identity.claims.sub,
      iat: identity.claims.iat,
    });
    if (revoked.connection) {
      return this.closeConnection(conn, kRealtimeCloseCodes.forbidden, "revoked");
    }

    if (isRoomRevoked(revoked, frame.room)) {
      return this.sendError(conn, kRealtimeErrorCodes.forbidden, "Access revoked", frame.id, frame.room);
    }

    if (conn.state !== "authenticated") return;
    const membership: Membership & { conn: Connection } = {
      conn,
      room: frame.room,
      key: roomKey(pid, frame.room),
      index: conn.nextIndex++,
      epoch: "",
      buffer: [],
      pattern: decision.rule.pattern,
      presence: authorizeRoomOp({
        rules,
        grants: identity.claims.grants,
        room: frame.room,
        op: "presence",
        origin: conn.origin,
      }).ok,
      webhook: webhookMembershipFor(decision.rule, {
        connectionId: conn.id,
        sub: identity.claims.sub,
        info: identity.claims.info,
        meta: identity.claims.meta,
      }),
    };
    conn.rooms.set(frame.room, membership);
    let wm: { epoch: string; seq: string };
    let presence: RealtimePresenceMember[] | undefined;
    let resume: { items: RealtimeHistoryItem[] } | { reason: string } | undefined;
    try {
      await this.addLocalMember(pid, frame.room, membership);
      await this.membership.join({
        projectId: pid,
        room: frame.room,
        connectionId: conn.id,
        webhook: membership.webhook,
      });
      if (membership.removed) this.recordLeave(pid, membership, conn.id);
      else if (membership.presence) {
        await this.enterPresence(conn, membership);
      }

      // Subscribed: anything published from here on is buffered, so the
      // watermark read below can't miss messages.
      wm = await getRoomWatermark(this.ctx, pid, frame.room);
      if (membership.presence) {
        presence = await readRealtimePresence(this.ctx, pid, frame.room);
      }

      if (frame.resumeFrom) {
        resume = await this.planResume({
          projectId: pid,
          room: frame.room,
          rules,
          grants: identity.claims.grants,
          origin: conn.origin,
          from: frame.resumeFrom,
          watermark: wm,
        });
      }
    } catch (error) {
      if (conn.rooms.get(frame.room) === membership) {
        conn.rooms.delete(frame.room);
        this.removeLocalMember(membership);
      }

      throw error;
    }

    if (conn.rooms.get(frame.room) !== membership || conn.state !== "authenticated") {
      return;
    }

    membership.epoch = wm.epoch;
    this.send(conn, {
      op: "joined",
      id: frame.id,
      room: frame.room,
      roomIndex: membership.index,
      epoch: wm.epoch,
      seq: wm.seq,
      ...(presence ? { presence } : {}),
      ...(resume && "items" in resume ? { resumed: true } : {}),
    });
    if (resume) {
      this.metrics.inc("realtime_resumes_total", {
        result: "items" in resume ? "replayed" : resume.reason,
      });
      if ("items" in resume) {
        for (const item of resume.items) {
          this.send(conn, {
            op: "message",
            room: frame.room,
            event: item.event,
            data: item.data,
            seq: item.seq,
            from: item.from,
          });
        }
      } else {
        this.send(conn, { op: "resync_required", room: frame.room, reason: resume.reason });
      }
    }

    const buffered = membership.buffer ?? [];
    membership.buffer = null;
    const watermark = BigInt(wm.seq);
    for (const envelope of buffered) {
      if (envelope.s && envelope.e === wm.epoch && BigInt(envelope.s) <= watermark) {
        continue;
      }

      this.deliver(membership, envelope);
    }

    if (membership.bufferOverflow) {
      membership.bufferOverflow = false;
      this.metrics.inc("realtime_join_buffer_overflows_total");
      this.send(conn, { op: "resync_required", room: frame.room, reason: "overflow" });
    }

    this.metrics.inc("realtime_joins_total");
  }

  /**
   * Decides whether a join can resume from the client's cursor: the epoch must
   * match, the cursor must not be ahead of the room, the token and rule must
   * allow history, and every event after the cursor must still be retained.
   */
  private async planResume(params: {
    projectId: string;
    room: string;
    rules: Awaited<ReturnType<RealtimePolicyCache["getRules"]>>;
    grants: IRealtimeTokenClaims["grants"];
    origin: string | null;
    from: { epoch: string; seq: string };
    watermark: { epoch: string; seq: string };
  }): Promise<{ items: RealtimeHistoryItem[] } | { reason: string }> {
    const { from, watermark } = params;
    if (from.epoch !== watermark.epoch) return { reason: "epoch" };
    if (BigInt(from.seq) > BigInt(watermark.seq)) return { reason: "ahead" };
    const decision = authorizeRoomOp({
      rules: params.rules,
      grants: params.grants,
      room: params.room,
      op: "history",
      origin: params.origin,
    });
    if (!decision.ok || !decision.rule.history) return { reason: "history_unavailable" };
    const replay = await readRealtimeReplay(this.ctx, {
      projectId: params.projectId,
      room: params.room,
      afterSeq: from.seq,
      throughSeq: watermark.seq,
      retentionMs: decision.rule.history.retentionSec * 1000,
    });
    return replay.ok ? { items: replay.items } : { reason: replay.reason };
  }

  private leave(conn: Connection, room: string, id?: string, code?: number, reason?: string) {
    const membership = conn.rooms.get(room);
    if (membership) {
      conn.rooms.delete(room);
      this.removeLocalMember(membership as Membership & { conn: Connection });
    }

    this.send(conn, {
      op: "left",
      room,
      ...(id ? { id } : {}),
      ...(code ? { code } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  private async publish(
    conn: Connection,
    frame: Extract<RealtimeClientFrame, { op: "publish" }>
  ) {
    const identity = conn.identity!;
    const { claims } = identity;
    const membership = conn.rooms.get(frame.room);
    if (!membership) {
      return this.sendError(conn, kRealtimeErrorCodes.notJoined, "Join the room before publishing", frame.id, frame.room);
    }

    const rules = await this.policy.getRules(claims.pid);
    const decision = authorizeRoomOp({
      rules,
      grants: claims.grants,
      room: frame.room,
      op: "publish",
      origin: conn.origin,
    });
    if (!decision.ok) {
      return this.sendDenied(conn, decision.reason, frame.id, frame.room);
    }

    const rule = decision.rule;
    const payloadBytes = payloadByteLength(frame.data);
    if (payloadBytes > rule.maxPayloadBytes) {
      return this.sendError(conn, kRealtimeErrorCodes.payloadTooLarge, `Payload exceeds ${rule.maxPayloadBytes} bytes`, frame.id, frame.room);
    }

    let bucket = conn.publishBuckets.get(rule.pattern);
    if (!bucket) {
      bucket = new LocalTokenBucket(rule.publishRatePerSec);
      conn.publishBuckets.set(rule.pattern, bucket);
    } else {
      bucket.setRate(rule.publishRatePerSec);
    }

    const local = bucket.consume();
    if (!local.allowed) {
      this.metrics.inc("realtime_rate_limited_total", { scope: "connection_publish" });
      return this.sendError(conn, kRealtimeErrorCodes.rateLimited, "Publishing too fast", frame.id, frame.room, local.retryAfterMs);
    }

    const { limits } = this.config;
    const quota = await this.policy.getQuota(claims.pid);
    const daily = await this.quotaGuard.checkPublish(claims.pid, quota);
    if (!daily.ok) {
      this.metrics.inc("realtime_quota_denials_total", { kind: "daily_publishes" });
      return this.sendError(
        conn,
        kRealtimeErrorCodes.quotaExceeded,
        "Daily publish quota reached; it resets at 00:00 UTC",
        frame.id,
        frame.room,
        daily.retryAfterMs
      );
    }

    const userId = `${claims.pid}:${claims.sub}`;
    const projectMessagesPerSec = quota.messagesPerSec ?? limits.projectMessagesPerSec;
    const projectBytesPerSec = quota.bytesPerSec ?? limits.projectBytesPerSec;
    const rate = await consumeRealtimeRates(this.ctx, [
      { scope: "user_messages", id: userId, ratePerSec: limits.userMessagesPerSec },
      { scope: "user_bytes", id: userId, ratePerSec: limits.userBytesPerSec, cost: payloadBytes },
      { scope: "project_messages", id: claims.pid, ratePerSec: projectMessagesPerSec },
      { scope: "project_bytes", id: claims.pid, ratePerSec: projectBytesPerSec, cost: payloadBytes },
    ]);
    if (!rate.allowed) {
      this.metrics.inc("realtime_rate_limited_total", { scope: rate.deniedScope ?? "unknown" });
      return this.sendError(conn, kRealtimeErrorCodes.rateLimited, "Publishing too fast", frame.id, frame.room, rate.retryAfterMs);
    }

    try {
      const result = await publishToRoom(this.ctx, {
        projectId: claims.pid,
        room: frame.room,
        event: frame.event,
        data: frame.data,
        from: {
          sub: claims.sub,
          connectionId: conn.id,
          ...(claims.info ? { info: claims.info } : {}),
        },
        publisher: `sub:${claims.sub}`,
        publishId: frame.id,
        exclude: frame.echo ? [] : [conn.id],
        ephemeral: frame.ephemeral,
        history: rule.history,
        webhookRuleId: wantsClientEventWebhook(rule) ? rule.id : undefined,
      });
      this.metrics.inc("realtime_publishes_total", { source: "socket" });
      this.usage.add(claims.pid, "publishes", 1);
      this.send(conn, {
        op: "ack",
        id: frame.id,
        ...("seq" in result ? { seq: result.seq } : {}),
      });
    } catch (error) {
      if (error instanceof RealtimePublishConflictError) {
        return this.sendError(conn, kRealtimeErrorCodes.publishConflict, error.message, frame.id, frame.room);
      }

      if (error instanceof RealtimePublishUncertainError) {
        return this.sendError(conn, kRealtimeErrorCodes.unavailable, error.message, frame.id, frame.room);
      }

      throw error;
    }
  }

  /**
   * Swaps the token without reconnecting. Reverifies everything, keeps project
   * and subject, and removes memberships the new token no longer allows
   * before acknowledging.
   */
  private async refresh(
    conn: Connection,
    frame: Extract<RealtimeClientFrame, { op: "auth.refresh" }>
  ) {
    const current = conn.identity!;
    let next: Identity;
    try {
      next = await this.verify(conn, frame.token);
      assertRefreshKeepsIdentity(current.claims, next.claims);
    } catch (error) {
      if (error instanceof RealtimeAuthError && error.code === "forbidden") {
        this.metrics.inc("realtime_auth_failures_total", { reason: "refresh_forbidden" });
        return this.closeConnection(conn, kRealtimeCloseCodes.forbidden, "refresh forbidden");
      }

      const code =
        error instanceof RealtimeAuthError && error.code === "token_expired"
          ? kRealtimeErrorCodes.tokenExpired
          : error instanceof RealtimeAuthError && error.code === "invalid_token"
            ? kRealtimeErrorCodes.invalidToken
            : kRealtimeErrorCodes.unavailable;
      return this.sendError(conn, code, "Refresh failed", frame.id);
    }

    if (conn.state !== "authenticated") return;
    const result = await evaluateConnectionAccess({
      identity: { claims: next.claims, kid: next.kid, origin: conn.origin },
      rooms: [...conn.rooms.keys()].map((room) => ({ room })),
      policy: this.policy,
      revocations: this.revocations,
    });
    if (result.close) {
      return this.closeConnection(conn, result.close.code, result.close.reason);
    }

    for (const { room, reason } of result.leave) {
      this.leave(conn, room, undefined, kRealtimeCloseCodes.forbidden, reason);
    }

    this.setIdentity(conn, next);
    this.send(conn, {
      op: "authenticated",
      id: frame.id,
      connectionId: conn.id,
      expiresAt: next.expiresAt,
    });
  }

  // --- History ---

  private async readHistory(
    conn: Connection,
    frame: Extract<RealtimeClientFrame, { op: "history" }>
  ) {
    const { claims } = conn.identity!;
    if (!conn.rooms.has(frame.room)) {
      return this.sendError(conn, kRealtimeErrorCodes.notJoined, "Join the room before reading history", frame.id, frame.room);
    }

    const rules = await this.policy.getRules(claims.pid);
    const decision = authorizeRoomOp({
      rules,
      grants: claims.grants,
      room: frame.room,
      op: "history",
      origin: conn.origin,
    });
    if (!decision.ok) {
      if (decision.reason === "op_disabled") {
        return this.sendError(conn, kRealtimeErrorCodes.historyUnavailable, "History is not enabled for this room", frame.id, frame.room);
      }

      return this.sendDenied(conn, decision.reason, frame.id, frame.room);
    }

    conn.historyBucket ??= new LocalTokenBucket(
      kRealtimeLimits.historyReadsPerSec,
      kRealtimeLimits.historyReadsPerSec * 2
    );
    const allowed = conn.historyBucket.consume();
    if (!allowed.allowed) {
      this.metrics.inc("realtime_rate_limited_total", { scope: "connection_history" });
      return this.sendError(conn, kRealtimeErrorCodes.rateLimited, "Reading history too fast", frame.id, frame.room, allowed.retryAfterMs);
    }

    const history = decision.rule.history!;
    const page = await readRealtimeHistory(this.ctx, {
      projectId: claims.pid,
      room: frame.room,
      before: frame.before,
      limit: Math.min(frame.limit, history.maxLength),
      retentionMs: history.retentionSec * 1000,
    });
    this.metrics.inc("realtime_history_reads_total");
    this.send(conn, historyFrame(frame.id, frame.room, page));
  }

  // --- Presence ---

  private async enterPresence(conn: Connection, membership: Membership) {
    const { claims } = conn.identity!;
    await setRealtimePresence(this.ctx, {
      projectId: claims.pid,
      room: membership.room,
      connectionId: conn.id,
      sub: claims.sub,
      ...(claims.info ? { info: claims.info } : {}),
      ...(membership.presenceState ? { state: membership.presenceState } : {}),
    });
  }

  private async setPresence(
    conn: Connection,
    frame: Extract<RealtimeClientFrame, { op: "presence.set" }>
  ) {
    const membership = conn.rooms.get(frame.room);
    if (!membership) {
      return this.sendError(conn, kRealtimeErrorCodes.notJoined, "Join the room first", frame.id, frame.room);
    }

    if (!membership.presence) {
      return this.sendError(conn, kRealtimeErrorCodes.forbidden, "Presence is not enabled for this room", frame.id, frame.room);
    }

    if (Buffer.byteLength(JSON.stringify(frame.state)) > kRealtimeLimits.maxPresenceStateBytes) {
      return this.sendError(conn, kRealtimeErrorCodes.payloadTooLarge, `Presence state exceeds ${kRealtimeLimits.maxPresenceStateBytes} bytes`, frame.id, frame.room);
    }

    conn.presenceBucket ??= new LocalTokenBucket(
      kRealtimeLimits.presenceSetsPerSec,
      kRealtimeLimits.presenceSetsPerSec * 2
    );
    const allowed = conn.presenceBucket.consume();
    if (!allowed.allowed) {
      this.metrics.inc("realtime_rate_limited_total", { scope: "connection_presence" });
      return this.sendError(conn, kRealtimeErrorCodes.rateLimited, "Updating presence too fast", frame.id, frame.room, allowed.retryAfterMs);
    }

    membership.presenceState = frame.state;
    await this.enterPresence(conn, membership);
    this.metrics.inc("realtime_presence_updates_total");
    if (frame.id) this.send(conn, { op: "ack", id: frame.id });
  }

  /** Re-announces every local presence, e.g. after Redis lost this node's records. */
  private async restorePresence() {
    for (const local of this.localRooms.values()) {
      for (const member of local.members) {
        if (!member.presence || member.removed || member.conn.state !== "authenticated") continue;
        await this.enterPresence(member.conn, member);
      }
    }
  }

  // --- Rechecks and control ---

  private recheckAll(reason: string) {
    for (const conn of this.connections.values()) {
      if (conn.state === "authenticated") void this.recheck(conn, reason);
    }
  }

  private recheckProject(projectId: string, filter?: (conn: Connection) => boolean) {
    for (const conn of this.connectionsByProject.get(projectId) ?? []) {
      if (conn.state === "authenticated" && (!filter || filter(conn))) {
        void this.recheck(conn, "control");
      }
    }
  }

  /** Re-evaluates a connection; runs through the connection queue. */
  private recheck(conn: Connection, reason: string) {
    conn.queue = conn.queue.then(async () => {
      if (conn.state !== "authenticated" || !conn.identity) return;
      const result = await evaluateConnectionAccess({
        identity: {
          claims: conn.identity.claims,
          kid: conn.identity.kid,
          origin: conn.origin,
        },
        rooms: [...conn.rooms.keys()].map((room) => ({ room })),
        policy: this.policy,
        revocations: this.revocations,
      });
      if (result.close) {
        // Policy outages are handled by the Redis outage timer instead of
        // dropping every connection on a transient failure.
        if (result.close.code === kRealtimeCloseCodes.serviceRestart && reason === "interval") {
          return;
        }

        this.metrics.inc("realtime_recheck_closes_total", { reason: result.close.reason });
        return this.closeConnection(conn, result.close.code, result.close.reason);
      }

      for (const { room, reason: leaveReason } of result.leave) {
        this.metrics.inc("realtime_recheck_leaves_total");
        this.leave(conn, room, undefined, kRealtimeCloseCodes.forbidden, leaveReason);
      }
    }).catch((error) => {
      this.logger.error("Recheck failed", { error });
    });
  }

  private onRedisMessage(channel: string, message: string) {
    if (channel === this.keys.controlChannel()) {
      const control = decodeControlMessage(message);
      if (control) this.onControl(control);
      return;
    }

    const parsed = this.keys.parseRoomChannel(channel);
    if (!parsed) return;
    const local = this.localRooms.get(roomKey(parsed.projectId, parsed.room));
    if (!local) return;
    const envelope = decodeRoomEnvelope(message);
    if (!envelope) return;

    const diff = presenceDiffFromEnvelope(envelope);
    let diffJson: string | undefined;
    let messageJson: string | undefined;
    let cursorJson: string | undefined;
    for (const member of local.members) {
      if (diff) {
        if (!member.presence) continue;
        if (member.buffer) {
          this.bufferEnvelope(member, envelope);
          continue;
        }

        diffJson ??= encodeServerFrame({ op: "presence.diff", room: local.room, ...diff });
        this.sendRaw(member.conn, diffJson);
        continue;
      }

      if (member.buffer) {
        this.bufferEnvelope(member, envelope);
        continue;
      }

      if (envelope.e && member.epoch && envelope.e !== member.epoch) {
        member.epoch = envelope.e;
        this.send(member.conn, {
          op: "resync_required",
          room: member.room,
          reason: "epoch",
        });
        continue;
      }

      if (envelope.x.includes(member.conn.id)) {
        if (!envelope.s) continue;
        cursorJson ??= encodeServerFrame({ op: "cursor", room: local.room, seq: envelope.s });
        this.sendRaw(member.conn, cursorJson);
      } else {
        messageJson ??= encodeServerFrame(messageFrame(local.room, envelope));
        this.sendRaw(member.conn, messageJson);
      }
    }
  }

  private bufferEnvelope(member: Membership, envelope: RealtimeRoomEnvelope) {
    if (member.buffer!.length >= this.config.joinBufferEnvelopes) {
      member.bufferOverflow = true;
      return;
    }

    member.buffer!.push(envelope);
  }

  private deliver(member: Membership & { conn: Connection }, envelope: RealtimeRoomEnvelope) {
    const diff = presenceDiffFromEnvelope(envelope);
    if (diff) {
      if (!member.presence) return;
      return this.send(member.conn, { op: "presence.diff", room: member.room, ...diff });
    }

    if (envelope.e && envelope.e !== member.epoch) {
      member.epoch = envelope.e;
      return this.send(member.conn, { op: "resync_required", room: member.room, reason: "epoch" });
    }

    if (envelope.x.includes(member.conn.id)) {
      if (envelope.s) this.send(member.conn, { op: "cursor", room: member.room, seq: envelope.s });
      return;
    }

    this.send(member.conn, messageFrame(member.room, envelope));
  }

  private onControl(message: IRealtimeControlMessage) {
    switch (message.type) {
      case "policy.invalidate":
        this.policy.invalidate(message.projectId);
        return this.recheckProject(message.projectId);
      case "revocation":
        return this.recheckProject(
          message.projectId,
          (conn) =>
            (!message.jti || conn.identity?.claims.jti === message.jti) &&
            (!message.sub || conn.identity?.claims.sub === message.sub)
        );
      case "kick":
        return this.kick(message);
    }
  }

  /** Disconnects current matches; filters intersect. */
  private kick(message: Extract<IRealtimeControlMessage, { type: "kick" }>) {
    for (const conn of [...(this.connectionsByProject.get(message.projectId) ?? [])]) {
      const claims = conn.identity?.claims;
      if (!claims) continue;
      if (message.connectionId && conn.id !== message.connectionId) continue;
      if (message.sub && claims.sub !== message.sub) continue;
      if (message.jti && claims.jti !== message.jti) continue;

      if (message.room || message.roomPattern) {
        for (const room of [...conn.rooms.keys()]) {
          if (message.room && room !== message.room) continue;
          if (message.roomPattern && !matchRoomPattern(message.roomPattern, room)) continue;
          this.leave(conn, room, undefined, message.code, message.reason);
        }
      } else {
        this.closeConnection(conn, message.code, message.reason);
      }
    }
  }

  // --- Local rooms ---

  private async addLocalMember(
    projectId: string,
    room: string,
    membership: Membership & { conn: Connection }
  ) {
    const key = roomKey(projectId, room);
    let local = this.localRooms.get(key);
    if (!local) {
      local = {
        projectId,
        room,
        channel: this.keys.roomChannel(projectId, room),
        members: new Set(),
      };
      this.localRooms.set(key, local);
      local.members.add(membership);
      await this.subscriber.subscribe(local.channel);
      return;
    }

    local.members.add(membership);
    // Another join may still be subscribing; Redis processes our commands
    // in order, so a no-op subscribe waits for it.
    await this.subscriber.subscribe(local.channel);
  }

  private removeLocalMember(membership: Membership & { conn: Connection }) {
    membership.removed = true;
    const local = this.localRooms.get(membership.key);
    if (!local) return;
    this.recordLeave(local.projectId, membership, membership.conn.id);
    local.members.delete(membership);
    if (local.members.size === 0) {
      this.localRooms.delete(membership.key);
      this.subscriber.unsubscribe(local.channel).catch(() => {});
    }
  }

  private recordLeave(projectId: string, membership: Membership, connectionId: string) {
    this.membership
      .leave({ projectId, room: membership.room, connectionId })
      .catch(() => {
        this.membershipDirty = true;
      });
  }

  private currentMemberships() {
    const records = [];
    for (const local of this.localRooms.values()) {
      for (const member of local.members) {
        if (member.conn.state !== "authenticated") continue;
        records.push({
          projectId: local.projectId,
          room: local.room,
          connectionId: member.conn.id,
          webhook: member.webhook,
        });
      }
    }

    return records;
  }

  /** Renews this node's lease, repairs its records and clears dead nodes'. */
  private async maintainMembership() {
    if (this.stopped || this.draining) return;
    try {
      const kept = await this.membership.renew();
      if (!kept || this.membershipDirty) {
        this.membershipDirty = false;
        const result = await this.membership.reconcile(this.currentMemberships());
        this.metrics.inc("realtime_membership_repairs_total", {}, result.added + result.removed);
        await this.restorePresence();
      }

      const cleaned = await this.membership.cleanupDeadNodes();
      if (cleaned.nodes) {
        this.metrics.inc("realtime_dead_nodes_cleaned_total", {}, cleaned.nodes);
        this.logger.info("Cleaned up dead nodes", cleaned);
      }
    } catch (error) {
      this.membershipDirty = true;
      if (this.sample("membership")) {
        this.logger.warn("Failed to maintain room membership", { error });
      }
    }
  }

  // --- Sending and closing ---

  private send(conn: Connection, frame: RealtimeServerFrame) {
    this.sendRaw(conn, encodeServerFrame(frame));
  }

  private sendRaw(conn: Connection, json: string) {
    if (conn.state === "closed" || !conn.ws) return;
    const status = conn.ws.send(json, false);
    this.metrics.inc("realtime_messages_out_total");
    this.metrics.inc("realtime_bytes_out_total", {}, json.length);
    const pid = conn.identity?.claims.pid;
    if (pid) {
      this.usage.add(pid, "messagesOut", 1);
      this.usage.add(pid, "bytesOut", json.length);
    }
    // uWS closes the socket itself when a send is dropped
    // (closeOnBackpressureLimit), so slow consumers never buffer unboundedly.
    if (status === 2) this.metrics.inc("realtime_backpressure_closes_total");
  }

  private sendError(
    conn: Connection,
    code: RealtimeErrorCode,
    message: string,
    id?: string,
    room?: string,
    retryAfterMs?: number
  ) {
    this.send(conn, makeErrorFrame({ code, message, id, room, retryAfterMs }));
  }

  private sendDenied(
    conn: Connection,
    reason: RealtimeRoomDenyReason,
    id: string | undefined,
    room: string
  ) {
    this.sendError(
      conn,
      reason === "invalid_room" ? kRealtimeErrorCodes.invalidRoom : kRealtimeErrorCodes.forbidden,
      denyMessages[reason],
      id,
      room
    );
  }

  private closeConnection(conn: Connection, code: number, reason: string) {
    if (conn.state === "closed") return;
    if (conn.ws) {
      // end() triggers onClose, which does the cleanup.
      conn.ws.end(code, reason.slice(0, 120));
    } else {
      this.cleanup(conn);
    }
  }

  private onClose(ws: uWS.WebSocket<UserData>, code: number) {
    const { conn } = ws.getUserData();
    this.metrics.inc("realtime_connections_closed_total", { code: String(code) });
    if (code === 1006 && conn.state === "authenticated") {
      this.metrics.inc("realtime_abnormal_closes_total");
    }

    this.cleanup(conn);
  }

  private cleanup(conn: Connection) {
    if (conn.state === "closed") return;
    conn.state = "closed";
    conn.ws = undefined;
    clearTimeout(conn.authTimer);
    clearTimeout(conn.expiryTimer);
    this.releaseUnauthenticated(conn);
    for (const membership of conn.rooms.values()) {
      this.removeLocalMember(membership as Membership & { conn: Connection });
    }

    conn.rooms.clear();
    this.connections.delete(conn.id);
    const pid = conn.identity?.claims.pid;
    if (pid) {
      const set = this.connectionsByProject.get(pid);
      if (set?.delete(conn)) this.usage.connectionClosed(pid);
      if (set && set.size === 0) this.connectionsByProject.delete(pid);
    }

    void this.releaseSlots(conn);
  }

  private async releaseSlots(conn: Connection) {
    const slots = conn.slots;
    conn.slots = [];
    await Promise.all(
      slots.map((slot) =>
        releaseRealtimeConnectionSlot(this.ctx, { ...slot, connectionId: conn.id }).catch(() => {})
      )
    );
  }

  private async renewSlots() {
    const slots = [];
    for (const conn of this.connections.values()) {
      for (const slot of conn.slots) slots.push({ ...slot, connectionId: conn.id });
    }

    try {
      await renewRealtimeConnectionSlots(this.ctx, slots, {
        leaseMs: this.config.connectionLeaseMs,
      });
    } catch (error) {
      if (this.sample("renew-slots")) {
        this.logger.warn("Failed to renew connection slots", { error });
      }
    }
  }

  /** Test hook: connection count and local room count. */
  stats() {
    return {
      connections: this.connections.size,
      unauthenticated: this.unauthenticated,
      localRooms: this.localRooms.size,
    };
  }
}

const denyMessages: Record<RealtimeRoomDenyReason, string> = {
  invalid_room: "Invalid room name",
  no_rule: "No rule allows this room",
  no_grant: "Token does not grant this room",
  op_disabled: "Operation is disabled for this room",
  origin_not_allowed: "Origin not allowed for this room",
};

/** Not narrowed by TypeScript, for state checks after an await. */
function isClosed(conn: Connection) {
  return conn.state === "closed";
}

function roomKey(projectId: string, room: string) {
  return `${projectId}\u0000${room}`;
}

function messageFrame(room: string, envelope: RealtimeRoomEnvelope): RealtimeServerFrame {
  return {
    op: "message",
    room,
    event: envelope.ev,
    data: envelope.d,
    from: envelope.f,
    ...(envelope.s ? { seq: envelope.s } : {}),
  };
}

function listen(app: uWS.TemplatedApp, host: string, port: number) {
  return new Promise<uWS.us_listen_socket>((resolve, reject) => {
    app.listen(host, port, (socket) => {
      if (socket) resolve(socket);
      else reject(new Error(`Failed to listen on ${host}:${port}`));
    });
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
