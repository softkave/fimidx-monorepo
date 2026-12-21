import type { IRealtimeUsageDayResponse } from "fimidx-core/definitions/realtimeApi";
import { describe, expect, it } from "vitest";
import {
  describeSender,
  formatBytes,
  formatMinutes,
  mergeHistoryPages,
  previewData,
  quotaRows,
  summarizeUsage,
  usageRangeFor,
} from "../realtimeInspector";

const day = (
  overrides: Partial<IRealtimeUsageDayResponse>,
): IRealtimeUsageDayResponse => ({
  day: "2026-12-01",
  connectionMs: 0,
  connectionMinutes: 0,
  connections: 0,
  peakConnections: 0,
  messagesIn: 0,
  bytesIn: 0,
  messagesOut: 0,
  bytesOut: 0,
  publishes: 0,
  ...overrides,
});

const item = (seq: string) => ({
  seq,
  event: "e",
  data: null,
  from: { server: true as const },
  at: 0,
});

describe("realtime inspector helpers", () => {
  it("sums usage and takes the highest peak", () => {
    expect(summarizeUsage([])).toMatchObject({ publishes: 0, peakConnections: 0 });
    expect(
      summarizeUsage([
        day({ publishes: 5, connections: 2, peakConnections: 2, connectionMinutes: 1.5, bytesIn: 10 }),
        day({ publishes: 7, connections: 1, peakConnections: 9, connectionMinutes: 0.25, bytesOut: 4 }),
      ]),
    ).toEqual({
      publishes: 12,
      connections: 3,
      peakConnections: 9,
      connectionMinutes: 1.75,
      messagesIn: 0,
      messagesOut: 0,
      bytesIn: 10,
      bytesOut: 4,
    });
  });

  it("builds an inclusive UTC range ending today", () => {
    const now = Date.parse("2026-12-21T23:59:59Z");
    expect(usageRangeFor(1, now)).toEqual({ fromDay: "2026-12-21", toDay: "2026-12-21" });
    expect(usageRangeFor(7, now)).toEqual({ fromDay: "2026-12-15", toDay: "2026-12-21" });
    expect(usageRangeFor(30, Date.parse("2027-01-10T00:00:00Z"))).toEqual({
      fromDay: "2026-12-12",
      toDay: "2027-01-10",
    });
  });

  it("formats sizes and durations", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MiB");
    expect(formatBytes(1024 ** 4 * 3)).toBe("3.0 TiB");
    expect(formatMinutes(12.345)).toBe("12.3 min");
    expect(formatMinutes(90)).toBe("1.5 h");
  });

  it("names senders and previews data", () => {
    expect(describeSender({ server: true })).toBe("server");
    expect(describeSender({ sub: "u1", connectionId: "c" })).toBe("u1");
    expect(
      describeSender({ sub: "u1", connectionId: "c", info: { name: "Ada" } }),
    ).toBe("Ada (u1)");
    expect(previewData(undefined)).toBe("");
    expect(previewData("hi")).toBe("hi");
    expect(previewData({ a: 1 })).toBe('{"a":1}');
    expect(previewData("x".repeat(10), 5)).toBe("xxxx…");
  });

  it("merges history pages oldest first without repeats", () => {
    const merged = mergeHistoryPages(
      [item("8"), item("9"), item("10")],
      // Pages in load order: the first older page is the nearest one.
      [[item("6"), item("7"), item("8")], [item("4"), item("5")]],
    );
    expect(merged.map((i) => i.seq)).toEqual(["4", "5", "6", "7", "8", "9", "10"]);
    expect(mergeHistoryPages([], [])).toEqual([]);
  });

  it("lists only the limits an operator set, with daily usage", () => {
    const none = {
      maxConnections: null,
      messagesPerSec: null,
      bytesPerSec: null,
      dailyPublishes: null,
      dailyConnectionMinutes: null,
    };
    expect(quotaRows(none, day({}))).toEqual([]);
    const rows = quotaRows(
      { ...none, dailyPublishes: 200, dailyConnectionMinutes: 0, maxConnections: 50, messagesPerSec: 10 },
      day({ publishes: 150, connectionMinutes: 3 }),
    );
    expect(rows).toEqual([
      { label: "Publishes today", used: 150, limit: 200, unit: "publishes", percent: 75 },
      { label: "Connection time today", used: 3, limit: 0, unit: "min", percent: 100 },
      { label: "Concurrent connections", limit: 50, unit: "connections" },
      { label: "Client publishes", limit: 10, unit: "per second" },
    ]);
    // Over quota never shows more than full, and no usage today counts as zero.
    expect(quotaRows({ ...none, dailyPublishes: 10 }, day({ publishes: 99 }))[0].percent).toBe(100);
    expect(quotaRows({ ...none, dailyPublishes: 10 }, undefined)[0]).toMatchObject({ used: 0, percent: 0 });
  });
});
