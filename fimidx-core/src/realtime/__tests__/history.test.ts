import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { realtimeServerFrameSchema } from "../../definitions/realtimeProtocol.js";
import { makeRealtimeTestRedis } from "../../vitest/realtime.js";
import {
  deleteRealtimeSubjectEvents,
  historyFrame,
  readRealtimeHistory,
  readRealtimeReplay,
} from "../history.js";
import { publishToRoom } from "../publish.js";

describe("realtime history", () => {
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;
  const history = { maxLength: 100, retentionSec: 3_600 };
  const retentionMs = history.retentionSec * 1000;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
  });

  afterAll(async () => {
    await redis.close();
  });

  const ids = () => ({ projectId: `p_${uuidv7()}`, room: "doc:1" });

  async function publish(
    target: { projectId: string; room: string },
    sub: string | null,
    n: number,
    options: { history?: typeof history; nowMs?: number } = {},
  ) {
    for (let i = 1; i <= n; i++) {
      await publishToRoom(redis, {
        ...target,
        event: "note",
        data: { sub, i },
        from: sub ? { sub, connectionId: `c_${sub}` } : { server: true },
        history: options.history ?? history,
        nowMs: options.nowMs,
      });
    }
  }

  const read = (
    target: { projectId: string; room: string },
    params: {
      before?: string;
      limit?: number;
      nowMs?: number;
      maxBytes?: number;
    } = {},
  ) =>
    readRealtimeHistory(redis, {
      ...target,
      limit: params.limit ?? 50,
      retentionMs,
      ...params,
    });

  it("returns pages oldest first and pages back with `before`", async () => {
    const target = ids();
    await publish(target, "alice", 5);

    const latest = await read(target, { limit: 2 });
    expect(latest.items.map((i) => i.seq)).toEqual(["4", "5"]);
    expect(latest).toMatchObject({ hasMore: true, gap: false, headSeq: "5" });
    expect(latest.items[1]).toMatchObject({
      event: "note",
      data: { sub: "alice", i: 5 },
      from: { sub: "alice", connectionId: "c_alice" },
    });

    const older = await read(target, { limit: 2, before: latest.items[0].seq });
    expect(older.items.map((i) => i.seq)).toEqual(["2", "3"]);
    expect(older.hasMore).toBe(true);

    const oldest = await read(target, { limit: 2, before: older.items[0].seq });
    expect(oldest.items.map((i) => i.seq)).toEqual(["1"]);
    expect(oldest).toMatchObject({ hasMore: false, gap: false });

    const frame = historyFrame("h1", target.room, latest);
    expect(realtimeServerFrameSchema.safeParse(frame).success).toBe(true);
  });

  it("is empty for rooms without history", async () => {
    const target = ids();
    expect(await read(target)).toEqual({
      items: [],
      hasMore: false,
      gap: false,
      epoch: null,
      headSeq: null,
    });
  });

  it("trims by length without reporting a gap, and hides expired entries", async () => {
    const target = ids();
    const small = { maxLength: 3, retentionSec: 3_600 };
    await publish(target, "alice", 5, { history: small });
    const trimmed = await read(target);
    expect(trimmed.items.map((i) => i.seq)).toEqual(["3", "4", "5"]);
    expect(trimmed).toMatchObject({ hasMore: false, gap: false });

    // Everything is older than the rule's retention: nothing is returned, and
    // the room's later events are reported as missing.
    const later = await read(target, {
      nowMs: Date.now() + retentionMs + 60_000,
    });
    expect(later.items).toEqual([]);
    expect(later.gap).toBe(true);
  });

  it("caps a page by size", async () => {
    const target = ids();
    await publish(target, "alice", 6);
    const page = await read(target, { maxBytes: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(true);
  });

  it("deletes a subject's events everywhere and reports the gaps", async () => {
    const roomA = ids();
    const roomB = { projectId: roomA.projectId, room: "doc:2" };
    const otherProject = ids();
    // alice, bob, alice, server, alice in room A; alice in room B and another project.
    for (const sub of ["alice", "bob", "alice", null, "alice"]) {
      await publish(roomA, sub, 1);
    }
    await publish(roomB, "alice", 2);
    await publish(otherProject, "alice", 1);

    expect((await read(roomA)).gap).toBe(false);
    expect(
      await deleteRealtimeSubjectEvents(redis, {
        projectId: roomA.projectId,
        sub: "alice",
      }),
    ).toEqual({ deleted: 5 });

    const pageA = await read(roomA);
    expect(pageA.items.map((i) => i.seq)).toEqual(["2", "4"]);
    expect(
      pageA.items.map((i) => (i.from as { sub?: string }).sub ?? "server"),
    ).toEqual(["bob", "server"]);
    expect(pageA.gap).toBe(true);
    // Everything in room B was alice's, so only the gap remains.
    const pageB = await read(roomB);
    expect(pageB.items).toEqual([]);
    expect(pageB.gap).toBe(true);
    // Other projects are untouched.
    expect((await read(otherProject)).items).toHaveLength(1);

    // Repeating finds nothing; new events from the subject are indexed again.
    expect(
      await deleteRealtimeSubjectEvents(redis, {
        projectId: roomA.projectId,
        sub: "alice",
      }),
    ).toEqual({ deleted: 0 });
    await publish(roomA, "alice", 1);
    expect((await read(roomA)).items.at(-1)?.seq).toBe("6");
    expect(
      await deleteRealtimeSubjectEvents(redis, {
        projectId: roomA.projectId,
        sub: "alice",
      }),
    ).toEqual({ deleted: 1 });
  });

  it("keeps deleting across batches and ignores trimmed entries", async () => {
    const target = ids();
    const small = { maxLength: 2, retentionSec: 3_600 };
    await publish(target, "alice", 7, { history: small });
    // Five of alice's seven events were trimmed, but still sit in the index.
    expect(
      await deleteRealtimeSubjectEvents(redis, {
        projectId: target.projectId,
        sub: "alice",
        batchSize: 3,
      }),
    ).toEqual({ deleted: 2 });
    expect((await read(target)).items).toEqual([]);
    expect(
      await redis.redis.exists(
        redis.keys.subjectIndex(target.projectId, "alice"),
      ),
    ).toBe(0);
  });

  it("does not index server publishes or rooms without history", async () => {
    const target = ids();
    await publish(target, null, 2);
    await publishToRoom(redis, {
      ...target,
      room: "doc:nohist",
      event: "note",
      data: 1,
      from: { sub: "alice", connectionId: "c" },
    });
    expect(
      await redis.redis.exists(
        redis.keys.subjectIndex(target.projectId, "alice"),
      ),
    ).toBe(0);
  });

  describe("replay", () => {
    const replay = (
      target: { projectId: string; room: string },
      afterSeq: string,
      throughSeq: string,
      extra: { maxEvents?: number; maxBytes?: number; nowMs?: number } = {},
    ) =>
      readRealtimeReplay(redis, {
        ...target,
        afterSeq,
        throughSeq,
        retentionMs,
        ...extra,
      });

    it("returns the events after the cursor through the watermark", async () => {
      const target = ids();
      await publish(target, "alice", 6);
      const result = await replay(target, "2", "5");
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.items.map((i) => i.seq)).toEqual(["3", "4", "5"]);
        expect(result.items[0]).toMatchObject({ event: "note", data: { i: 3 } });
      }
      expect(await replay(target, "6", "6")).toEqual({ ok: true, items: [] });
    });

    it("refuses ranges with deleted, trimmed, expired or oversized events", async () => {
      const target = ids();
      await publish(target, "alice", 2);
      await publish(target, "bob", 1);
      await deleteRealtimeSubjectEvents(redis, {
        projectId: target.projectId,
        sub: "alice",
      });
      expect(await replay(target, "0", "3")).toMatchObject({
        ok: false,
        reason: "gap",
      });
      expect(await replay(target, "2", "3")).toMatchObject({ ok: true });

      const small = ids();
      await publish(small, null, 8, { history: { maxLength: 3, retentionSec: 3_600 } });
      expect(await replay(small, "2", "8")).toMatchObject({ ok: false, reason: "gap" });
      expect(await replay(small, "5", "8")).toMatchObject({ ok: true });

      const old = ids();
      await publish(old, null, 2, { nowMs: Date.now() - 2 * retentionMs });
      expect(await replay(old, "0", "2")).toMatchObject({
        ok: false,
        reason: "expired",
      });

      const big = ids();
      await publish(big, null, 5);
      expect(await replay(big, "0", "5", { maxEvents: 4 })).toMatchObject({
        ok: false,
        reason: "too_large",
      });
      expect(await replay(big, "0", "5", { maxBytes: 10 })).toMatchObject({
        ok: false,
        reason: "too_large",
      });
    });
  });
});
