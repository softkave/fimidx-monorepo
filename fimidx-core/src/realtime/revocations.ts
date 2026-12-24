import type { Redis } from "ioredis";
import { kRealtimeLimits } from "../definitions/realtime.js";
import { isValidRoomPattern, matchRoomPattern } from "./rooms.js";
import type { RealtimeRedisKeys } from "./redisKeys.js";

/** Hash field used for revocations that apply to the whole connection. */
const kAllRooms = "";

/**
 * Upserts one revocation field: keeps the later cutoff and the later expiry,
 * and only ever extends the key TTL. Fields are `{cutoff}:{untilMs}`.
 */
const kUpsertScript = `
local existing = redis.call("HGET", KEYS[1], ARGV[1])
local cutoff = tonumber(ARGV[2])
local untilMs = tonumber(ARGV[3])
if existing then
  local sep = string.find(existing, ":", 1, true)
  local oldCutoff = tonumber(string.sub(existing, 1, sep - 1))
  local oldUntil = tonumber(string.sub(existing, sep + 1))
  if oldCutoff > cutoff then cutoff = oldCutoff end
  if oldUntil > untilMs then untilMs = oldUntil end
end
redis.call("HSET", KEYS[1], ARGV[1], string.format("%d:%d", cutoff, untilMs))
local ttl = redis.call("PTTL", KEYS[1])
local want = untilMs - tonumber(ARGV[4])
if ttl < want then redis.call("PEXPIRE", KEYS[1], want) end
return 1`;

/** Tokens issued at or before the cutoff second are revoked. */
const kJtiCutoff = Number.MAX_SAFE_INTEGER;

export interface RealtimeRevocationCheck {
  /** The whole connection is revoked: close with 4403. */
  connection: boolean;
  /** Room patterns this token may no longer use. */
  roomPatterns: string[];
}

export interface RealtimeRevokeInput {
  projectId: string;
  /** Deny one token. */
  jti?: string;
  /** Deny every token for this subject issued at or before now. */
  sub?: string;
  /** Limit the revocation to rooms matching this pattern. */
  roomPattern?: string;
}

/**
 * Project-scoped token denials and subject cutoffs, stored in Redis for the
 * longest lifetime of any token they could affect (15 minutes plus skew).
 * Checked at auth, refresh, join and on periodic recheck, so a node that
 * misses the control-channel broadcast still enforces them.
 */
export class RealtimeRevocations {
  constructor(
    private readonly redis: Redis,
    private readonly keys: RealtimeRedisKeys
  ) {}

  static retentionMs() {
    return (
      (kRealtimeLimits.maxTokenLifetimeSec + kRealtimeLimits.clockSkewSec) *
      1000
    );
  }

  async revoke(input: RealtimeRevokeInput & { nowMs?: number }) {
    const { projectId, jti, sub, roomPattern } = input;
    if (!jti && !sub) {
      throw new Error("Revocation needs a jti or a sub");
    }

    if (roomPattern !== undefined && !isValidRoomPattern(roomPattern)) {
      throw new Error("Invalid room pattern");
    }

    const nowMs = input.nowMs ?? Date.now();
    const untilMs = nowMs + RealtimeRevocations.retentionMs();
    const field = roomPattern ?? kAllRooms;
    const writes: Promise<unknown>[] = [];
    if (jti) {
      writes.push(
        this.redis.eval(
          kUpsertScript,
          1,
          this.keys.revokedJti(projectId, jti),
          field,
          String(kJtiCutoff),
          String(untilMs),
          String(nowMs)
        )
      );
    }

    if (sub) {
      writes.push(
        this.redis.eval(
          kUpsertScript,
          1,
          this.keys.revokedSubject(projectId, sub),
          field,
          String(Math.floor(nowMs / 1000)),
          String(untilMs),
          String(nowMs)
        )
      );
    }

    await Promise.all(writes);
  }

  /** Throws if Redis is unavailable; callers must fail closed. */
  async check(params: {
    projectId: string;
    jti: string;
    sub: string;
    iat: number;
    nowMs?: number;
  }): Promise<RealtimeRevocationCheck> {
    const nowMs = params.nowMs ?? Date.now();
    const [jtiFields, subFields] = await Promise.all([
      this.redis.hgetall(this.keys.revokedJti(params.projectId, params.jti)),
      this.redis.hgetall(this.keys.revokedSubject(params.projectId, params.sub)),
    ]);

    const result: RealtimeRevocationCheck = { connection: false, roomPatterns: [] };
    for (const fields of [jtiFields, subFields]) {
      for (const [field, value] of Object.entries(fields)) {
        const parsed = parseValue(value);
        if (!parsed || parsed.untilMs <= nowMs || params.iat > parsed.cutoff) {
          continue;
        }

        if (field === kAllRooms) {
          result.connection = true;
        } else if (!result.roomPatterns.includes(field)) {
          result.roomPatterns.push(field);
        }
      }
    }

    return result;
  }
}

function parseValue(value: string) {
  const [cutoff, untilMs] = value.split(":").map(Number);
  if (!Number.isFinite(cutoff) || !Number.isFinite(untilMs)) {
    return undefined;
  }

  return { cutoff, untilMs };
}

export function isRoomRevoked(check: RealtimeRevocationCheck, room: string) {
  return (
    check.connection ||
    check.roomPatterns.some((pattern) => matchRoomPattern(pattern, room))
  );
}
