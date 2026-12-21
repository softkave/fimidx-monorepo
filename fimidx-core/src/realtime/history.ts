import type { Redis } from "ioredis";
import type { z } from "zod";
import type {
  realtimeHistoryItemSchema,
  RealtimeServerFrame,
} from "../definitions/realtimeProtocol.js";
import type { RealtimeRedisKeys } from "./redisKeys.js";

export type RealtimeHistoryItem = z.infer<typeof realtimeHistoryItemSchema>;

type Ctx = { redis: Redis; keys: RealtimeRedisKeys };

/** Soft cap on the serialized size of one page, so a page stays sendable. */
export const kRealtimeHistoryPageBytes = 512 * 1024;

export interface RealtimeHistoryPage {
  /** Oldest first. */
  items: RealtimeHistoryItem[];
  /** Older retained events exist before the first item. */
  hasMore: boolean;
  /**
   * Events are missing inside the returned range or at the head: a deleted
   * event, or entries lost to trimming or a restart. Callers that need a
   * contiguous history must resync from their snapshot instead.
   */
  gap: boolean;
  epoch: string | null;
  /** The room's latest sequence, or null if the room has none. */
  headSeq: string | null;
}

/**
 * Reads retained events newest-first from `before` (exclusive; the head if
 * omitted) and returns them oldest-first. `retentionMs` is the rule's current
 * retention: older entries are hidden even if Redis hasn't expired them yet.
 */
export async function readRealtimeHistory(
  ctx: Ctx,
  params: {
    projectId: string;
    room: string;
    before?: string;
    limit: number;
    retentionMs: number;
    maxBytes?: number;
    nowMs?: number;
  },
): Promise<RealtimeHistoryPage> {
  const { projectId, room } = params;
  const [epoch, headSeq] = await ctx.redis.hmget(
    ctx.keys.roomMeta(projectId, room),
    "epoch",
    "seq",
  );
  const end = params.before === undefined ? "+" : `(${params.before}-0`;
  const raw = await ctx.redis.xrevrange(
    ctx.keys.roomHistory(projectId, room),
    end,
    "-",
    "COUNT",
    params.limit + 1,
  );

  const minTime = (params.nowMs ?? Date.now()) - params.retentionMs;
  const maxBytes = params.maxBytes ?? kRealtimeHistoryPageBytes;
  const newestFirst: RealtimeHistoryItem[] = [];
  let hasMore = false;
  let bytes = 0;
  for (const [id, fields] of raw) {
    const item = parseEntry(id, fields);
    if (!item) continue;
    // Entries are ordered by time too, so the first expired one ends the page.
    if (item.at < minTime) break;
    if (newestFirst.length >= params.limit) {
      hasMore = true;
      break;
    }

    const size = JSON.stringify(item).length;
    if (newestFirst.length > 0 && bytes + size > maxBytes) {
      hasMore = true;
      break;
    }

    bytes += size;
    newestFirst.push(item);
  }

  const items = newestFirst.reverse();
  let gap = false;
  for (let i = 1; i < items.length && !gap; i++) {
    gap = BigInt(items[i].seq) !== BigInt(items[i - 1].seq) + 1n;
  }

  if (!gap && params.before === undefined && headSeq && headSeq !== "0") {
    // Reading from the head: the newest retained event must be the room's last.
    gap = items.length === 0 || items[items.length - 1].seq !== headSeq;
  }

  return { items, hasMore, gap, epoch, headSeq };
}

function parseEntry(id: string, fields: string[]): RealtimeHistoryItem | null {
  const record: Record<string, string> = {};
  for (let i = 0; i + 1 < fields.length; i += 2)
    record[fields[i]] = fields[i + 1];
  try {
    return {
      seq: id.split("-")[0],
      event: JSON.parse(record.ev) as string,
      data: JSON.parse(record.d),
      from: JSON.parse(record.f),
      at: Number(record.t),
    };
  } catch {
    return null;
  }
}

export function historyFrame(
  id: string,
  room: string,
  page: RealtimeHistoryPage,
): Extract<RealtimeServerFrame, { op: "history" }> {
  return {
    op: "history",
    id,
    room,
    items: page.items,
    hasMore: page.hasMore,
    ...(page.gap ? { gap: true } : {}),
  };
}

/**
 * Permanently deletes the retained events a subject published, in any room of
 * the project, leaving gaps that readers report as `gap`. Safe to repeat and
 * to run while the subject is still publishing; call again to catch events
 * published meanwhile.
 */
export async function deleteRealtimeSubjectEvents(
  ctx: Ctx,
  params: { projectId: string; sub: string; batchSize?: number },
): Promise<{ deleted: number }> {
  const index = ctx.keys.subjectIndex(params.projectId, params.sub);
  const batchSize = params.batchSize ?? 500;
  let deleted = 0;
  for (;;) {
    const members = await ctx.redis.zrange(index, 0, batchSize - 1);
    if (!members.length) break;

    const byRoom = new Map<string, string[]>();
    for (const member of members) {
      const sep = member.indexOf("\u0000");
      if (sep <= 0) continue;
      const room = member.slice(0, sep);
      const seqs = byRoom.get(room) ?? [];
      seqs.push(member.slice(sep + 1));
      byRoom.set(room, seqs);
    }

    for (const [room, seqs] of byRoom) {
      const removed = await ctx.redis.xdel(
        ctx.keys.roomHistory(params.projectId, room),
        ...seqs.map((seq) => `${seq}-0`),
      );
      deleted += removed;
      await ctx.redis.zrem(
        ctx.keys.roomHistoryTimes(params.projectId, room),
        ...seqs,
      );
    }

    await ctx.redis.zrem(index, ...members);
  }

  return { deleted };
}
