import type {
  RealtimeClientFrameInput,
  RealtimeServerFrame,
} from "../definitions/realtimeProtocol.js";

/**
 * Frozen `fimidx.realtime.v1` frame examples, one per op. Snapshot tested;
 * SDKs and docs should be generated from or checked against these.
 */
export const kRealtimeClientFrameExamples: Record<
  RealtimeClientFrameInput["op"],
  RealtimeClientFrameInput
> = {
  auth: { op: "auth", token: "<connection-jwt>" },
  "auth.refresh": { op: "auth.refresh", id: "r1", token: "<connection-jwt>" },
  join: {
    op: "join",
    id: "j1",
    room: "post:123:comments",
    resumeFrom: { epoch: "e01J9Z", seq: "41" },
  },
  leave: { op: "leave", id: "l1", room: "post:123:comments" },
  publish: {
    op: "publish",
    id: "pub_01J9Z8Q4",
    room: "post:123:comments",
    event: "comment.created",
    data: { commentId: "c9", text: "Nice" },
  },
  "presence.set": {
    op: "presence.set",
    room: "post:123:comments",
    state: { typing: true },
  },
  history: {
    op: "history",
    id: "h1",
    room: "post:123:comments",
    before: "41",
    limit: 20,
  },
};

export const kRealtimeServerFrameExamples: Record<
  RealtimeServerFrame["op"],
  RealtimeServerFrame
> = {
  authenticated: {
    op: "authenticated",
    connectionId: "c_01J9Z8Q4",
    expiresAt: 1_767_225_600_000,
  },
  joined: {
    op: "joined",
    id: "j1",
    room: "post:123:comments",
    roomIndex: 0,
    epoch: "e01J9Z",
    seq: "41",
    presence: [
      {
        sub: "user_1",
        connectionIds: ["c_01J9Z8Q4"],
        info: { name: "Ada", color: "#e11d48" },
        state: { typing: false },
      },
    ],
  },
  left: { op: "left", room: "post:123:comments", code: 4403, reason: "revoked" },
  message: {
    op: "message",
    room: "post:123:comments",
    event: "comment.created",
    data: { commentId: "c9", text: "Nice" },
    seq: "42",
    from: { sub: "user_1", connectionId: "c_01J9Z8Q4", info: { name: "Ada" } },
  },
  cursor: { op: "cursor", room: "post:123:comments", seq: "42" },
  "presence.diff": {
    op: "presence.diff",
    room: "post:123:comments",
    joins: [{ sub: "user_2", connectionIds: ["c_2"] }],
    leaves: [{ sub: "user_3", connectionId: "c_3" }],
    updates: [
      { sub: "user_1", connectionIds: ["c_01J9Z8Q4"], state: { typing: true } },
    ],
  },
  ack: { op: "ack", id: "pub_01J9Z8Q4", seq: "42" },
  error: {
    op: "error",
    id: "pub_01J9Z8Q4",
    code: "rate_limited",
    message: "Slow down",
    retryable: true,
    room: "post:123:comments",
  },
  history: {
    op: "history",
    id: "h1",
    room: "post:123:comments",
    items: [
      {
        seq: "40",
        event: "comment.created",
        data: { commentId: "c8" },
        from: { server: true },
        at: 1_767_225_000_000,
      },
    ],
    hasMore: false,
  },
  resync_required: {
    op: "resync_required",
    room: "post:123:comments",
    reason: "gap",
  },
};
