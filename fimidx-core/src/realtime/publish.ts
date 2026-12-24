import { createHash, randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import type { z } from "zod";
import {
  kRealtimeLimits,
  type IRealtimeRuleSettings,
} from "../definitions/realtime.js";
import type {
  RealtimeServerFrame,
  realtimeSenderSchema,
} from "../definitions/realtimeProtocol.js";
import type { RealtimeRedisKeys } from "./redisKeys.js";
import {
  kRealtimeWebhookMaxDataBytes,
  kWebhookLuaHelpers,
} from "./webhooks.js";

export type RealtimeSender = z.infer<typeof realtimeSenderSchema>;

/** Placeholder key for the subject index when a publish has no subject. */
const kNoSubject = "\u0000none";
/** History retention is at most 7 days; the subject index never needs more. */
const kSubjectIndexMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
/** Per-subject cap, so a chatty user can't grow the index without bound. */
const kSubjectIndexMaxEntries = 200_000;

/** Room metadata (epoch, seq) outlives idle history so sequences continue. */
const kRoomMetaIdleTtlMs = 7 * 24 * 60 * 60 * 1000;

/**
 * Atomic per-room publish. All keys share the room hash tag.
 *
 * KEYS: 1 meta, 2 dedupe (may be unused), 3 history, 4 history times,
 *       5 subject index (unused without history or a client publisher),
 *       6 webhook stream (unused without a webhook rule id)
 * ARGV: 1 channel, 2 fingerprint ("" = no dedupe), 3 nowMs, 4 dedupeTtlMs,
 *       5 historyMaxLen (0 = off), 6 historyRetentionMs, 7 newEpoch,
 *       8 event (JSON string), 9 data (JSON), 10 from (JSON),
 *       11 exclude (JSON array), 12 ephemeral ("1"/"0"), 13 metaTtlMs,
 *       14 publisher sub or "", 15 room, 16 index max age ms,
 *       17 index max entries, 18 webhook rule id ("" = no client.event),
 *       19 project id, 20 largest webhook data in bytes
 *
 * Returns {"ok", epoch, seq} | {"dup", epoch, seq} | {"conflict"} |
 * {"ephemeral"} | {"wrongtype", key}.
 */
const kPublishScript = `${kWebhookLuaHelpers}
local function typeOk(key, expected)
  local t = redis.call("TYPE", key)["ok"]
  return t == "none" or t == expected
end
if not typeOk(KEYS[1], "hash") then return {"wrongtype", "meta"} end
if not typeOk(KEYS[2], "string") then return {"wrongtype", "dedupe"} end
if not typeOk(KEYS[3], "stream") then return {"wrongtype", "history"} end
if not typeOk(KEYS[4], "zset") then return {"wrongtype", "historyTimes"} end
if not typeOk(KEYS[5], "zset") then return {"wrongtype", "subjectIndex"} end
if not typeOk(KEYS[6], "stream") then return {"wrongtype", "webhooks"} end

local channel = ARGV[1]
local fingerprint = ARGV[2]
local now = tonumber(ARGV[3])
local dedupeTtl = tonumber(ARGV[4])
local histMax = tonumber(ARGV[5])
local histRetention = tonumber(ARGV[6])
local event = ARGV[8]
local data = ARGV[9]
local from = ARGV[10]
local exclude = ARGV[11]

if ARGV[12] == "1" then
  redis.call("PUBLISH", channel,
    '{"ev":' .. event .. ',"d":' .. data .. ',"f":' .. from ..
    ',"x":' .. exclude .. ',"t":' .. ARGV[3] .. '}')
  return {"ephemeral"}
end

if fingerprint ~= "" then
  local stored = redis.call("GET", KEYS[2])
  if stored then
    local sep = string.find(stored, "|", 1, true)
    if string.sub(stored, 1, sep - 1) ~= fingerprint then
      return {"conflict"}
    end
    local rest = string.sub(stored, sep + 1)
    local sep2 = string.find(rest, "|", 1, true)
    return {"dup", string.sub(rest, 1, sep2 - 1), string.sub(rest, sep2 + 1)}
  end
end

local epoch = redis.call("HGET", KEYS[1], "epoch")
if not epoch then
  epoch = ARGV[7]
  redis.call("HSET", KEYS[1], "epoch", epoch, "seq", "0")
  -- Sequence state was recreated: history from an older epoch is invalid.
  redis.call("DEL", KEYS[3], KEYS[4])
end
redis.call("HINCRBY", KEYS[1], "seq", 1)
local seq = redis.call("HGET", KEYS[1], "seq")
redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[13]))

if histMax > 0 then
  redis.call("XADD", KEYS[3], "MAXLEN", histMax, seq .. "-0",
    "ev", event, "d", data, "f", from, "t", ARGV[3])
  redis.call("ZADD", KEYS[4], now, seq)
  redis.call("ZREMRANGEBYRANK", KEYS[4], 0, -(histMax + 1))
  redis.call("ZREMRANGEBYSCORE", KEYS[4], "-inf", "(" .. (now - histRetention))
  local oldest = redis.call("ZRANGE", KEYS[4], 0, 0)[1]
  if oldest then
    redis.call("XTRIM", KEYS[3], "MINID", oldest .. "-0")
  end
  redis.call("PEXPIRE", KEYS[3], histRetention)
  redis.call("PEXPIRE", KEYS[4], histRetention)
  if ARGV[14] ~= "" then
    -- Lets a user's events be found and deleted without scanning rooms.
    -- Entries trimmed from the stream linger here until they age out.
    redis.call("ZADD", KEYS[5], now, ARGV[15] .. "\0" .. seq)
    redis.call("ZREMRANGEBYSCORE", KEYS[5], "-inf", "(" .. (now - ARGV[16]))
    redis.call("ZREMRANGEBYRANK", KEYS[5], 0, -(ARGV[17] + 1))
    if redis.call("PTTL", KEYS[5]) < histRetention then
      redis.call("PEXPIRE", KEYS[5], histRetention)
    end
  end
end

if fingerprint ~= "" then
  redis.call("SET", KEYS[2], fingerprint .. "|" .. epoch .. "|" .. seq, "PX", dedupeTtl)
end

if ARGV[18] ~= "" then
  local wdata = data
  local truncated = ""
  if #data > tonumber(ARGV[20]) then
    wdata = "null"
    truncated = ',"truncated":true'
  end
  whEmit(KEYS[6], "client.event", ARGV[18], ARGV[19], ARGV[15], ARGV[3],
    '{"epoch":"' .. epoch .. '","seq":"' .. seq .. '","event":' .. event ..
    ',"data":' .. wdata .. ',"from":' .. from .. truncated .. '}')
end

redis.call("PUBLISH", channel,
  '{"e":"' .. epoch .. '","s":"' .. seq .. '","ev":' .. event ..
  ',"d":' .. data .. ',"f":' .. from .. ',"x":' .. exclude ..
  ',"t":' .. ARGV[3] .. '}')
return {"ok", epoch, seq}`;

export class RealtimePublishConflictError extends Error {
  readonly name = "RealtimePublishConflictError";
  constructor() {
    super("Publish ID was already used with a different payload");
  }
}

/** The publish may or may not have been applied; retry with the same ID. */
export class RealtimePublishUncertainError extends Error {
  readonly name = "RealtimePublishUncertainError";
  constructor(readonly cause: unknown) {
    super("Publish result is unknown; retry with the same publish ID");
  }
}

export interface RealtimePublishInput {
  projectId: string;
  room: string;
  event: string;
  data: unknown;
  from: RealtimeSender;
  /**
   * Dedupe scope, e.g. `sub:<sub>` for clients or `token:<clientTokenId>` for
   * backends. Required with `publishId`.
   */
  publisher?: string;
  publishId?: string;
  /** Connections that get a `cursor` instead of the message. */
  exclude?: string[];
  ephemeral?: boolean;
  history?: IRealtimeRuleSettings["history"];
  /** Emit a `client.event` webhook for the rule (client publishes only). */
  webhookRuleId?: string;
  nowMs?: number;
}

export type RealtimePublishResult =
  | { status: "published" | "duplicate"; epoch: string; seq: string }
  | { status: "ephemeral" };

export function makeRealtimeEpoch(nowMs = Date.now()) {
  return `${nowMs.toString(36)}${randomBytes(4).toString("hex")}`;
}

function fingerprintPublish(input: {
  event: string;
  dataJson: string;
  excludeJson: string;
}) {
  return createHash("sha256")
    .update(input.event)
    .update("\0")
    .update(input.dataJson)
    .update("\0")
    .update(input.excludeJson)
    .digest("base64url");
}

/**
 * Publishes through the room's atomic script. Fan-out happens only from the
 * Redis subscription, including on the publishing node. An `ack` means Redis
 * accepted the message, not that anyone received it.
 */
export async function publishToRoom(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  input: RealtimePublishInput
): Promise<RealtimePublishResult> {
  const { redis, keys } = ctx;
  const { projectId, room } = input;
  const nowMs = input.nowMs ?? Date.now();
  if (input.publishId && !input.publisher) {
    throw new Error("publisher is required with publishId");
  }

  const eventJson = JSON.stringify(input.event);
  const dataJson = JSON.stringify(input.data ?? null);
  const fromJson = JSON.stringify(input.from);
  const excludeJson = JSON.stringify([...new Set(input.exclude ?? [])].sort());
  const fingerprint =
    input.publishId && !input.ephemeral
      ? fingerprintPublish({ event: input.event, dataJson, excludeJson })
      : "";
  const history = input.ephemeral ? null : input.history ?? null;
  const subject = "sub" in input.from ? input.from.sub : "";
  const webhookRuleId =
    input.webhookRuleId && !input.ephemeral && "sub" in input.from
      ? input.webhookRuleId
      : "";

  let reply: unknown;
  try {
    reply = await redis.eval(
      kPublishScript,
      6,
      keys.roomMeta(projectId, room),
      keys.roomDedupe(
        projectId,
        room,
        input.publisher ?? "",
        input.publishId ?? ""
      ),
      keys.roomHistory(projectId, room),
      keys.roomHistoryTimes(projectId, room),
      keys.subjectIndex(projectId, subject || kNoSubject),
      keys.webhookStream(),
      keys.roomChannel(projectId, room),
      fingerprint,
      String(nowMs),
      String(kRealtimeLimits.dedupeWindowMs),
      String(history?.maxLength ?? 0),
      String((history?.retentionSec ?? 0) * 1000),
      makeRealtimeEpoch(nowMs),
      eventJson,
      dataJson,
      fromJson,
      excludeJson,
      input.ephemeral ? "1" : "0",
      String(
        Math.max(kRoomMetaIdleTtlMs, (history?.retentionSec ?? 0) * 1000)
      ),
      history ? subject : "",
      room,
      String(kSubjectIndexMaxAgeMs),
      String(kSubjectIndexMaxEntries),
      webhookRuleId,
      projectId,
      String(kRealtimeWebhookMaxDataBytes)
    );
  } catch (error) {
    throw new RealtimePublishUncertainError(error);
  }

  const [status, a, b] = reply as [string, string?, string?];
  switch (status) {
    case "ok":
      void redis
        .zadd(keys.projectActiveRooms(projectId), nowMs, room)
        .catch(() => {});
      return { status: "published", epoch: a!, seq: b! };
    case "dup":
      return { status: "duplicate", epoch: a!, seq: b! };
    case "ephemeral":
      return { status: "ephemeral" };
    case "conflict":
      throw new RealtimePublishConflictError();
    case "wrongtype":
      throw new Error(`Realtime room key has the wrong type: ${a}`);
    default:
      throw new RealtimePublishUncertainError(new Error("Unexpected reply"));
  }
}

const kWatermarkScript = `
if redis.call("TYPE", KEYS[1])["ok"] ~= "hash" and redis.call("EXISTS", KEYS[1]) == 1 then
  return {"wrongtype"}
end
local epoch = redis.call("HGET", KEYS[1], "epoch")
if not epoch then
  epoch = ARGV[1]
  redis.call("HSET", KEYS[1], "epoch", epoch, "seq", "0")
  redis.call("DEL", KEYS[2], KEYS[3])
end
redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[2]))
return {epoch, redis.call("HGET", KEYS[1], "seq")}`;

/**
 * The room's current epoch and last sequence, creating the epoch if the room
 * has none. Joiners must subscribe before reading this so nothing published
 * after the watermark is missed.
 */
export async function getRoomWatermark(
  ctx: { redis: Redis; keys: RealtimeRedisKeys },
  projectId: string,
  room: string
): Promise<{ epoch: string; seq: string }> {
  const reply = (await ctx.redis.eval(
    kWatermarkScript,
    3,
    ctx.keys.roomMeta(projectId, room),
    ctx.keys.roomHistory(projectId, room),
    ctx.keys.roomHistoryTimes(projectId, room),
    makeRealtimeEpoch(),
    String(kRoomMetaIdleTtlMs)
  )) as string[];
  if (reply[0] === "wrongtype") {
    throw new Error("Realtime room key has the wrong type: meta");
  }

  return { epoch: reply[0], seq: reply[1] };
}

/** A message as published on a room channel. */
export interface RealtimeRoomEnvelope {
  /** Absent for ephemeral messages. */
  e?: string;
  s?: string;
  ev: string;
  d: unknown;
  f: RealtimeSender;
  x: string[];
  t: number;
}

export function decodeRoomEnvelope(message: string): RealtimeRoomEnvelope | null {
  try {
    const value = JSON.parse(message) as RealtimeRoomEnvelope;
    if (
      !value ||
      typeof value.ev !== "string" ||
      !Array.isArray(value.x) ||
      typeof value.t !== "number"
    ) {
      return null;
    }

    return value;
  } catch {
    return null;
  }
}

/**
 * The frame one recipient gets for an envelope: the message, or for excluded
 * connections a payload-free `cursor` so their sequence stays contiguous.
 * Ephemeral messages are simply skipped for excluded connections.
 */
export function envelopeFrameFor(
  room: string,
  envelope: RealtimeRoomEnvelope,
  connectionId: string
): RealtimeServerFrame | null {
  if (envelope.x.includes(connectionId)) {
    return envelope.s ? { op: "cursor", room, seq: envelope.s } : null;
  }

  return {
    op: "message",
    room,
    event: envelope.ev,
    data: envelope.d,
    from: envelope.f,
    ...(envelope.s ? { seq: envelope.s } : {}),
  };
}
