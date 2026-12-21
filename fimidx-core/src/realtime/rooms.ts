import {
  type IRealtimeGrant,
  kRealtimeLimits,
  kRealtimeRoomNameRegex,
  kRealtimeRoomPatternRegex,
  type RealtimeGrantOp,
} from "../definitions/realtime.js";

/**
 * Room and pattern matching. Rooms and patterns are colon-delimited. Patterns
 * use literal segments or `*` for exactly one segment; there is no multi-
 * segment wildcard, so a pattern only matches rooms with the same number of
 * segments.
 */

export function isValidRoomName(room: string) {
  return (
    room.length > 0 &&
    room.length <= kRealtimeLimits.maxRoomNameLength &&
    kRealtimeRoomNameRegex.test(room) &&
    room.split(":").length <= kRealtimeLimits.maxRoomSegments
  );
}

export function isValidRoomPattern(pattern: string) {
  return (
    pattern.length > 0 &&
    pattern.length <= kRealtimeLimits.maxRoomNameLength &&
    kRealtimeRoomPatternRegex.test(pattern) &&
    pattern.split(":").length <= kRealtimeLimits.maxRoomSegments
  );
}

export function matchRoomPattern(pattern: string, room: string): boolean {
  const patternSegments = pattern.split(":");
  const roomSegments = room.split(":");
  if (patternSegments.length !== roomSegments.length) {
    return false;
  }

  for (let i = 0; i < patternSegments.length; i++) {
    const segment = patternSegments[i];
    if (segment !== "*" && segment !== roomSegments[i]) {
      return false;
    }
  }

  return true;
}

export function countLiteralSegments(pattern: string) {
  return pattern.split(":").filter((segment) => segment !== "*").length;
}

export function isExactPattern(pattern: string) {
  return !pattern.split(":").includes("*");
}

/** True if some room could match both patterns. */
export function patternsOverlap(a: string, b: string) {
  const aSegments = a.split(":");
  const bSegments = b.split(":");
  if (aSegments.length !== bSegments.length) {
    return false;
  }

  return aSegments.every(
    (segment, i) =>
      segment === "*" || bSegments[i] === "*" || segment === bSegments[i]
  );
}

/**
 * Rule precedence: an exact pattern wins, then the pattern with the most
 * literal segments. Equal-priority overlapping patterns are rejected at write
 * time (see `findConflictingRulePattern`), so the winner is unique.
 */
export function rulePriority(pattern: string) {
  const segments = pattern.split(":").length;
  const literal = countLiteralSegments(pattern);
  return literal === segments ? Number.MAX_SAFE_INTEGER : literal;
}

export function selectRuleForRoom<T extends { pattern: string }>(
  rules: readonly T[],
  room: string
): T | undefined {
  let best: T | undefined;
  let bestPriority = -1;
  for (const rule of rules) {
    if (!matchRoomPattern(rule.pattern, room)) {
      continue;
    }

    const priority = rulePriority(rule.pattern);
    if (priority > bestPriority) {
      best = rule;
      bestPriority = priority;
    }
  }

  return best;
}

/**
 * Returns an existing pattern that would make `pattern` ambiguous: same
 * priority and overlapping. Identical patterns also conflict.
 */
export function findConflictingRulePattern(
  existingPatterns: readonly string[],
  pattern: string
): string | undefined {
  const priority = rulePriority(pattern);
  return existingPatterns.find(
    (existing) =>
      existing === pattern ||
      (rulePriority(existing) === priority && patternsOverlap(existing, pattern))
  );
}

export function grantAllows(
  grants: readonly IRealtimeGrant[],
  room: string,
  op: RealtimeGrantOp
) {
  return grants.some(
    (grant) => grant.ops.includes(op) && matchRoomPattern(grant.room, room)
  );
}
