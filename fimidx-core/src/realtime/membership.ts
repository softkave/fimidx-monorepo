import type { Redis } from "ioredis";
import { kPresenceLuaHelpers } from "./presence.js";
import { kWebhookLuaHelpers, type RealtimeWebhookMembership } from "./webhooks.js";
import { matchRoomPattern } from "./rooms.js";
import type { RealtimeRedisKeys } from "./redisKeys.js";

/**
 * Records `connection -> node` in the room's member hash, indexes it under
 * the node and bumps the project's room count, all or nothing, emitting any
 * webhook events in the same step. Returns the room's connection count, or -1
 * if the record already existed. KEYS: 1 members, 2 node memberships, 3 room
 * counts, 4 webhook stream. ARGV: 1 connection, 2 node, 3 field, 4 record
 * JSON, 5 room, 6 now.
 */
const kJoinScript = `${kWebhookLuaHelpers}
if redis.call("HSETNX", KEYS[1], ARGV[1], ARGV[2]) == 0 then return -1 end
redis.call("HSET", KEYS[2], ARGV[3], ARGV[4])
local n = redis.call("HINCRBY", KEYS[3], ARGV[5], 1)
whJoined(KEYS[4], cjson.decode(ARGV[4]), n, ARGV[6])
return n`;

/**
 * Reverses a join, including the connection's presence (with a leave diff).
 * KEYS: 1 members, 2 node memberships, 3 room counts, 4 presence, 5 channel,
 * 6 webhook stream. Returns the remaining count, or -1 if not a member.
 */
const kLeaveScript = `${kPresenceLuaHelpers}${kWebhookLuaHelpers}
local raw = redis.call("HGET", KEYS[2], ARGV[2])
presenceRemove(KEYS[4], KEYS[5], ARGV[1], ARGV[4])
if redis.call("HDEL", KEYS[1], ARGV[1]) == 0 then
  redis.call("HDEL", KEYS[2], ARGV[2])
  return -1
end
redis.call("HDEL", KEYS[2], ARGV[2])
local n = redis.call("HINCRBY", KEYS[3], ARGV[3], -1)
if n <= 0 then redis.call("HDEL", KEYS[3], ARGV[3]) end
if raw then whLeft(KEYS[6], cjson.decode(raw), n, ARGV[4]) end
return n`;

/**
 * Removes every membership a node recorded, but only while its lease is
 * missing (ARGV[2] = "1" skips that check for a node releasing itself). A
 * record is only removed if it still belongs to that node. Returns the number
 * removed, or -1 if the node is alive. ARGV[3] is the current time in ms,
 * stamped on the leave diffs published for removed presence.
 */
const kCleanupScript = `${kPresenceLuaHelpers}${kWebhookLuaHelpers}
if ARGV[2] ~= "1" and redis.call("EXISTS", KEYS[1]) == 1 then return -1 end
local entries = redis.call("HGETALL", KEYS[2])
local removed = 0
for i = 2, #entries, 2 do
  local v = cjson.decode(entries[i])
  if redis.call("HGET", v.m, v.i) == ARGV[1] then
    if v.pr then presenceRemove(v.pr, v.ch, v.i, ARGV[3]) end
    redis.call("HDEL", v.m, v.i)
    local n = redis.call("HINCRBY", v.c, v.r, -1)
    if n <= 0 then redis.call("HDEL", v.c, v.r) end
    if v.wk then whLeft(v.wk, v, n, ARGV[3]) end
    removed = removed + 1
  end
end
redis.call("DEL", KEYS[2])
redis.call("SREM", KEYS[3], ARGV[1])
if ARGV[2] == "1" then redis.call("DEL", KEYS[1]) end
return removed`;

export interface RealtimeMembershipRecord {
  projectId: string;
  room: string;
  connectionId: string;
  /** Webhook events this connection's join and leave produce. */
  webhook?: RealtimeWebhookMembership;
}

interface StoredRecord {
  /** Room member hash key. */
  m: string;
  /** Project room count hash key. */
  c: string;
  r: string;
  i: string;
  p: string;
  /** Presence hash and room channel, so cleanup can publish leave diffs. */
  pr: string;
  ch: string;
  /** Webhook stream, rule, event flags and member payload (if any). */
  wk?: string;
  wr?: string;
  wf?: string;
  wd?: string;
}

/**
 * One node's view of room membership in Redis. Counts are per connection, so
 * a user with two tabs counts twice. Requires a single-primary Redis (the
 * scripts touch keys across rooms).
 */
export class RealtimeMembershipRegistry {
  constructor(
    private readonly redis: Redis,
    private readonly keys: RealtimeRedisKeys,
    readonly nodeId: string,
    private readonly leaseMs: number,
  ) {}

  private field(record: RealtimeMembershipRecord) {
    return `${record.connectionId}\n${record.projectId}\n${record.room}`;
  }

  /** Starts the lease. Call before recording members. */
  async register() {
    await this.redis
      .multi()
      .set(this.keys.nodeLease(this.nodeId), "1", "PX", this.leaseMs)
      .sadd(this.keys.nodes(), this.nodeId)
      .exec();
  }

  /**
   * Extends the lease. Returns false if it had expired, in which case the
   * caller must `reconcile` once the lease is back, because another node may
   * have removed this node's records.
   */
  async renew(): Promise<boolean> {
    const extended = await this.redis.set(
      this.keys.nodeLease(this.nodeId),
      "1",
      "PX",
      this.leaseMs,
      "XX",
    );
    if (extended === "OK") return true;
    await this.cleanupNode(this.nodeId);
    await this.register();
    return false;
  }

  async join(record: RealtimeMembershipRecord) {
    const { projectId, room, connectionId } = record;
    const members = this.keys.roomMembers(projectId, room);
    const counts = this.keys.projectRoomCounts(projectId);
    const value: StoredRecord = {
      m: members,
      c: counts,
      r: room,
      i: connectionId,
      p: projectId,
      pr: this.keys.roomPresence(projectId, room),
      ch: this.keys.roomChannel(projectId, room),
      ...(record.webhook
        ? {
            wk: this.keys.webhookStream(),
            wr: record.webhook.ruleId,
            wf: record.webhook.flags,
            wd: record.webhook.data,
          }
        : {}),
    };
    return Number(
      await this.redis.eval(
        kJoinScript,
        4,
        members,
        this.keys.nodeMemberships(this.nodeId),
        counts,
        this.keys.webhookStream(),
        connectionId,
        this.nodeId,
        this.field(record),
        JSON.stringify(value),
        room,
        String(Date.now()),
      ),
    );
  }

  async leave(record: RealtimeMembershipRecord) {
    const { projectId, room, connectionId } = record;
    return Number(
      await this.redis.eval(
        kLeaveScript,
        6,
        this.keys.roomMembers(projectId, room),
        this.keys.nodeMemberships(this.nodeId),
        this.keys.projectRoomCounts(projectId),
        this.keys.roomPresence(projectId, room),
        this.keys.roomChannel(projectId, room),
        this.keys.webhookStream(),
        connectionId,
        this.field(record),
        room,
        String(Date.now()),
      ),
    );
  }

  /**
   * Makes Redis match `current` exactly: drops records for memberships that
   * ended while Redis was unreachable and restores ones another node removed.
   */
  async reconcile(current: RealtimeMembershipRecord[]) {
    const stored = await this.redis.hgetall(
      this.keys.nodeMemberships(this.nodeId),
    );
    const wanted = new Map(current.map((r) => [this.field(r), r]));
    let added = 0;
    let removed = 0;
    for (const [field, raw] of Object.entries(stored)) {
      if (wanted.has(field)) continue;
      const v = JSON.parse(raw) as StoredRecord;
      await this.leave({ projectId: v.p, room: v.r, connectionId: v.i });
      removed++;
    }

    for (const [field, record] of wanted) {
      if (field in stored) continue;
      if ((await this.join(record)) !== -1) added++;
    }

    return { added, removed };
  }

  /** Removes this node's records and lease, e.g. after draining. */
  async release() {
    await this.redis.eval(
      kCleanupScript,
      3,
      this.keys.nodeLease(this.nodeId),
      this.keys.nodeMemberships(this.nodeId),
      this.keys.nodes(),
      this.nodeId,
      "1",
      String(Date.now()),
    );
  }

  /** Removes the records of nodes whose leases expired. */
  async cleanupDeadNodes() {
    const nodeIds = await this.redis.smembers(this.keys.nodes());
    let nodes = 0;
    let members = 0;
    for (const nodeId of nodeIds) {
      if (nodeId === this.nodeId) continue;
      const removed = await this.cleanupNode(nodeId);
      if (removed >= 0) {
        nodes++;
        members += removed;
      }
    }

    return { nodes, members };
  }

  private async cleanupNode(nodeId: string) {
    return Number(
      await this.redis.eval(
        kCleanupScript,
        3,
        this.keys.nodeLease(nodeId),
        this.keys.nodeMemberships(nodeId),
        this.keys.nodes(),
        nodeId,
        "0",
        String(Date.now()),
      ),
    );
  }
}

export interface RealtimeActiveRoom {
  room: string;
  /** Open connections joined to the room, across all nodes. */
  connections: number;
}

/**
 * Pages through a project's occupied rooms. `cursor` is opaque; null means
 * done. Pages may be smaller than `limit`, especially with a pattern.
 */
export async function listRealtimeActiveRooms(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: {
    projectId: string;
    cursor?: string;
    limit?: number;
    pattern?: string;
  },
): Promise<{ rooms: RealtimeActiveRoom[]; cursor: string | null }> {
  const [next, flat] = await ctx.redis.hscan(
    ctx.keys.projectRoomCounts(params.projectId),
    params.cursor ?? "0",
    "COUNT",
    params.limit ?? 100,
  );
  const rooms: RealtimeActiveRoom[] = [];
  for (let i = 0; i < flat.length; i += 2) {
    const room = flat[i];
    const connections = Number(flat[i + 1]);
    if (connections <= 0) continue;
    if (params.pattern && !matchRoomPattern(params.pattern, room)) continue;
    rooms.push({ room, connections });
  }

  return { rooms, cursor: next === "0" ? null : next };
}

export async function getRealtimeRoomConnectionCount(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  projectId: string,
  room: string,
) {
  return Number(
    (await ctx.redis.hget(ctx.keys.projectRoomCounts(projectId), room)) ?? 0,
  );
}
