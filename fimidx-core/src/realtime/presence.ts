import type { Redis } from "ioredis";
import { kRealtimeLimits } from "../definitions/realtime.js";
import type { realtimePresenceMemberSchema } from "../definitions/realtimeProtocol.js";
import type { z } from "zod";
import type { RealtimeRedisKeys } from "./redisKeys.js";

export type RealtimePresenceMember = z.infer<
  typeof realtimePresenceMemberSchema
>;

/** Event name of the server-generated diffs published on a room channel. */
export const kRealtimePresenceDiffEvent = "fimidx.presence.diff";

/** Presence hashes expire if nothing touches them, as a last-resort cleanup. */
const kPresenceIdleTtlMs = 24 * 60 * 60 * 1000;

/**
 * Lua helpers shared by every script that changes presence, so a diff is
 * published in the same atomic step as the change and diffs stay ordered.
 *
 * Presence records are `{s: sub, i?: infoJson, st?: stateJson, t: ms}` keyed by
 * connection ID. `i` and `st` are kept as raw JSON strings so empty arrays
 * survive (cjson would turn them into objects).
 */
export const kPresenceLuaHelpers = `
local function presenceMember(pres, sub)
  local ids = {}
  local info, state = nil, nil
  local stateT = -1
  local entries = redis.call("HGETALL", pres)
  for i = 1, #entries, 2 do
    local rec = cjson.decode(entries[i + 1])
    if rec.s == sub then
      ids[#ids + 1] = cjson.encode(entries[i])
      if rec.i and not info then info = rec.i end
      if rec.st and rec.t >= stateT then
        state = rec.st
        stateT = rec.t
      end
    end
  end
  if #ids == 0 then return nil end
  table.sort(ids)
  local json = '{"sub":' .. cjson.encode(sub) .. ',"connectionIds":[' .. table.concat(ids, ",") .. ']'
  if info then json = json .. ',"info":' .. info end
  if state then json = json .. ',"state":' .. state end
  return json .. '}'
end

local function presenceDiff(channel, joins, leaves, updates, now)
  redis.call("PUBLISH", channel,
    '{"ev":"${kRealtimePresenceDiffEvent}","d":{"joins":[' .. joins ..
    '],"leaves":[' .. leaves .. '],"updates":[' .. updates ..
    ']},"f":{"server":true},"x":[],"t":' .. now .. '}')
end

local function presenceRemove(pres, channel, conn, now)
  local raw = redis.call("HGET", pres, conn)
  if not raw then return end
  local rec = cjson.decode(raw)
  redis.call("HDEL", pres, conn)
  local remaining = presenceMember(pres, rec.s) or ""
  presenceDiff(channel, "",
    '{"sub":' .. cjson.encode(rec.s) .. ',"connectionId":' .. cjson.encode(conn) .. '}',
    remaining, now)
end
`;

/**
 * KEYS: 1 presence hash, 2 room channel
 * ARGV: 1 connectionId, 2 sub, 3 info JSON or "", 4 state JSON or "", 5 nowMs,
 *       6 idle ttl ms
 * Returns the user's grouped member as JSON.
 */
const kPresenceSetScript = `${kPresenceLuaHelpers}
local pres, channel = KEYS[1], KEYS[2]
local sub = ARGV[2]
local before = presenceMember(pres, sub)
local rec = { s = sub, t = tonumber(ARGV[5]) }
if ARGV[3] ~= "" then rec.i = ARGV[3] end
if ARGV[4] ~= "" then rec.st = ARGV[4] end
redis.call("HSET", pres, ARGV[1], cjson.encode(rec))
redis.call("PEXPIRE", pres, tonumber(ARGV[6]))
local after = presenceMember(pres, sub)
if before then
  presenceDiff(channel, "", "", after, ARGV[5])
else
  presenceDiff(channel, after, "", "", ARGV[5])
end
return after`;

/** KEYS: 1 presence hash, 2 room channel. ARGV: 1 connectionId, 2 nowMs. */
const kPresenceRemoveScript = `${kPresenceLuaHelpers}
presenceRemove(KEYS[1], KEYS[2], ARGV[1], ARGV[2])
return 1`;

export interface RealtimePresenceEntry {
  projectId: string;
  room: string;
  connectionId: string;
  sub: string;
  info?: Record<string, unknown>;
  /** Replaces this connection's state; omit to enter with none. */
  state?: Record<string, unknown>;
}

/**
 * Sets this connection's presence in a room and publishes a `joins` diff for
 * a user's first connection or an `updates` diff otherwise. Returns the
 * user's grouped member.
 */
export async function setRealtimePresence(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  entry: RealtimePresenceEntry,
  nowMs = Date.now(),
): Promise<RealtimePresenceMember> {
  const stateJson = entry.state ? JSON.stringify(entry.state) : "";
  if (Buffer.byteLength(stateJson) > kRealtimeLimits.maxPresenceStateBytes) {
    throw new RangeError("Presence state is too large");
  }

  const reply = (await ctx.redis.eval(
    kPresenceSetScript,
    2,
    ctx.keys.roomPresence(entry.projectId, entry.room),
    ctx.keys.roomChannel(entry.projectId, entry.room),
    entry.connectionId,
    entry.sub,
    entry.info ? JSON.stringify(entry.info) : "",
    stateJson,
    String(nowMs),
    String(kPresenceIdleTtlMs),
  )) as string;
  return JSON.parse(reply) as RealtimePresenceMember;
}

/** Removes a connection's presence and publishes a `leaves` diff. */
export async function removeRealtimePresence(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  params: { projectId: string; room: string; connectionId: string },
  nowMs = Date.now(),
) {
  await ctx.redis.eval(
    kPresenceRemoveScript,
    2,
    ctx.keys.roomPresence(params.projectId, params.room),
    ctx.keys.roomChannel(params.projectId, params.room),
    params.connectionId,
    String(nowMs),
  );
}

interface StoredPresence {
  s: string;
  i?: string;
  st?: string;
  t: number;
}

/**
 * Current members, one per user with all of that user's connection IDs. State
 * is the most recently set among the user's connections.
 */
export async function readRealtimePresence(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  projectId: string,
  room: string,
  limit: number = kRealtimeLimits.maxPresenceMembers,
): Promise<RealtimePresenceMember[]> {
  const stored = await ctx.redis.hgetall(
    ctx.keys.roomPresence(projectId, room),
  );
  const bySub = new Map<
    string,
    { ids: string[]; info?: string; state?: string; stateT: number }
  >();
  for (const [connectionId, raw] of Object.entries(stored)) {
    let rec: StoredPresence;
    try {
      rec = JSON.parse(raw) as StoredPresence;
    } catch {
      continue;
    }

    let group = bySub.get(rec.s);
    if (!group) {
      group = { ids: [], stateT: -1 };
      bySub.set(rec.s, group);
    }

    group.ids.push(connectionId);
    group.info ??= rec.i;
    if (rec.st && rec.t >= group.stateT) {
      group.state = rec.st;
      group.stateT = rec.t;
    }
  }

  return [...bySub.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit)
    .map(([sub, group]) => ({
      sub,
      connectionIds: group.ids.sort(),
      ...(group.info ? { info: JSON.parse(group.info) } : {}),
      ...(group.state ? { state: JSON.parse(group.state) } : {}),
    }));
}

export interface RealtimePresenceDiff {
  joins: RealtimePresenceMember[];
  leaves: { sub: string; connectionId: string }[];
  updates: RealtimePresenceMember[];
}

/** The diff carried by a room envelope, or null if it isn't one. */
export function presenceDiffFromEnvelope(envelope: {
  ev: string;
  d: unknown;
}): RealtimePresenceDiff | null {
  if (envelope.ev !== kRealtimePresenceDiffEvent) return null;
  const d = envelope.d as Partial<RealtimePresenceDiff> | null;
  if (
    !d ||
    !Array.isArray(d.joins) ||
    !Array.isArray(d.leaves) ||
    !Array.isArray(d.updates)
  ) {
    return null;
  }

  return d as RealtimePresenceDiff;
}
