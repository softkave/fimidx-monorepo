import { createHash } from "crypto";

/**
 * Redis key and channel names for realtime. Every name starts with the
 * configured prefix (environment and, in tests, run ID) because Redis Pub/Sub
 * ignores DB indexes. Per-room keys share the `{projectId:room}` hash tag so
 * one Lua script can touch them all under Redis Cluster.
 */
export class RealtimeRedisKeys {
  constructor(readonly prefix: string) {}

  private roomTag(projectId: string, room: string) {
    return `{${projectId}:${room}}`;
  }

  roomMeta(projectId: string, room: string) {
    return `${this.prefix}rt:${this.roomTag(projectId, room)}:meta`;
  }

  roomHistory(projectId: string, room: string) {
    return `${this.prefix}rt:${this.roomTag(projectId, room)}:hist`;
  }

  /** Sorted set of history seq by append time (ms), for time-based trimming. */
  roomHistoryTimes(projectId: string, room: string) {
    return `${this.prefix}rt:${this.roomTag(projectId, room)}:histts`;
  }

  roomDedupe(
    projectId: string,
    room: string,
    publisher: string,
    publishId: string
  ) {
    const scope = createHash("sha256")
      .update(publisher)
      .update("\0")
      .update(publishId)
      .digest("base64url");
    return `${this.prefix}rt:${this.roomTag(projectId, room)}:dd:${scope}`;
  }

  /** Hash of connectionId -> presence JSON. */
  roomPresence(projectId: string, room: string) {
    return `${this.prefix}rt:${this.roomTag(projectId, room)}:pres`;
  }

  /** Hash of connectionId -> nodeIncarnationId, for membership counts. */
  roomMembers(projectId: string, room: string) {
    return `${this.prefix}rt:${this.roomTag(projectId, room)}:mem`;
  }

  roomChannel(projectId: string, room: string) {
    return `${this.prefix}rt:ch:${this.roomTag(projectId, room)}`;
  }

  /** Pattern matching every room channel under this prefix. */
  roomChannelPattern() {
    return `${this.prefix}rt:ch:*`;
  }

  parseRoomChannel(channel: string): { projectId: string; room: string } | null {
    const head = `${this.prefix}rt:ch:{`;
    if (!channel.startsWith(head) || !channel.endsWith("}")) {
      return null;
    }

    const inner = channel.slice(head.length, -1);
    const sep = inner.indexOf(":");
    if (sep <= 0) {
      return null;
    }

    return { projectId: inner.slice(0, sep), room: inner.slice(sep + 1) };
  }

  /** Control channel: policy invalidation, revocations, kicks, drains. */
  controlChannel() {
    return `${this.prefix}rt:ctl`;
  }

  /** Sorted set of room -> last activity ms, per project. */
  projectActiveRooms(projectId: string) {
    return `${this.prefix}rt:rooms:${projectId}`;
  }

  /** Hash of room -> connections currently joined, per project. */
  projectRoomCounts(projectId: string) {
    return `${this.prefix}rt:roomcount:${projectId}`;
  }

  revokedJti(projectId: string, jti: string) {
    return `${this.prefix}rt:rev:${projectId}:jti:${hashPart(jti)}`;
  }

  /** Hash of room pattern ("*" for all rooms) -> cutoff epoch seconds. */
  revokedSubject(projectId: string, sub: string) {
    return `${this.prefix}rt:rev:${projectId}:sub:${hashPart(sub)}`;
  }

  nodeLease(nodeIncarnationId: string) {
    return `${this.prefix}rt:node:${nodeIncarnationId}`;
  }

  /** Set of live node incarnation IDs (lease keys hold the TTLs). */
  nodes() {
    return `${this.prefix}rt:nodes`;
  }

  /** Hash of connectionId -> JSON {projectId, room} for one node. */
  nodeMemberships(nodeIncarnationId: string) {
    return `${this.prefix}rt:nodemem:${nodeIncarnationId}`;
  }

  rateLimit(scope: string, id: string) {
    return `${this.prefix}rt:rl:${scope}:${hashPart(id)}`;
  }

  connectionCount(scope: string, id: string) {
    return `${this.prefix}rt:cc:${scope}:${hashPart(id)}`;
  }

  usage(projectId: string, day: string) {
    return `${this.prefix}rt:usage:${day}:${projectId}`;
  }

  usageDays() {
    return `${this.prefix}rt:usage:days`;
  }

  usageSyncLock() {
    return `${this.prefix}rt:lock:usagesync`;
  }

  policyLock(projectId: string) {
    return `${this.prefix}rt:lock:policy:${projectId}`;
  }

  webhookStream() {
    return `${this.prefix}rt:wh`;
  }

  /** Entries waiting for a retry, scored by when they are due. */
  webhookRetry() {
    return `${this.prefix}rt:wh:retry`;
  }

  /** Delivery attempts so far, by stream entry ID. */
  webhookAttempts() {
    return `${this.prefix}rt:wh:att`;
  }

  /** Entries given up on after the last attempt. */
  webhookDead() {
    return `${this.prefix}rt:wh:dead`;
  }

  /** Recent delivery results for a project. */
  webhookLog(projectId: string) {
    return `${this.prefix}rt:wh:log:${projectId}`;
  }

  subjectIndex(projectId: string, sub: string) {
    return `${this.prefix}rt:subidx:${projectId}:${hashPart(sub)}`;
  }
}

function hashPart(value: string) {
  return /^[\w.\-]{1,64}$/.test(value)
    ? value
    : createHash("sha256").update(value).digest("base64url");
}
