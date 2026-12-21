import type {
  IGetRealtimeHistoryEndpointResponse,
  IGetRealtimeUsageEndpointResponse,
  IRealtimeUsageDayResponse,
} from "fimidx-core/definitions/realtimeApi";

type HistoryItem = IGetRealtimeHistoryEndpointResponse["items"][number];

const kDayMs = 24 * 60 * 60 * 1000;

export const kUsageRanges = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
] as const;

/** The `days` UTC days ending today, inclusive. */
export function usageRangeFor(days: number, nowMs = Date.now()) {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const toDay = day(nowMs);
  const fromDay = day(Date.parse(`${toDay}T00:00:00Z`) - (days - 1) * kDayMs);
  return { fromDay, toDay };
}

export interface RealtimeUsageSummary {
  connections: number;
  connectionMinutes: number;
  peakConnections: number;
  messagesIn: number;
  messagesOut: number;
  bytesIn: number;
  bytesOut: number;
  publishes: number;
}

/** Sums the days; the peak is the highest day, not a sum. */
export function summarizeUsage(
  days: IRealtimeUsageDayResponse[],
): RealtimeUsageSummary {
  const summary: RealtimeUsageSummary = {
    connections: 0,
    connectionMinutes: 0,
    peakConnections: 0,
    messagesIn: 0,
    messagesOut: 0,
    bytesIn: 0,
    bytesOut: 0,
    publishes: 0,
  };
  for (const day of days) {
    summary.connections += day.connections;
    summary.connectionMinutes += day.connectionMinutes;
    summary.messagesIn += day.messagesIn;
    summary.messagesOut += day.messagesOut;
    summary.bytesIn += day.bytesIn;
    summary.bytesOut += day.bytesOut;
    summary.publishes += day.publishes;
    summary.peakConnections = Math.max(
      summary.peakConnections,
      day.peakConnections,
    );
  }
  summary.connectionMinutes = Math.round(summary.connectionMinutes * 100) / 100;
  return summary;
}

export function formatCount(value: number) {
  return Math.round(value).toLocaleString("en-US");
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function formatMinutes(minutes: number) {
  if (minutes < 60) return `${Math.round(minutes * 10) / 10} min`;
  const hours = minutes / 60;
  return `${hours.toFixed(hours >= 100 ? 0 : 1)} h`;
}

/** Who sent an event: a user (with their display name) or the server. */
export function describeSender(from: HistoryItem["from"]) {
  if ("server" in from && from.server) return "server";
  const sender = from as { sub: string; info?: { name?: string } };
  return sender.info?.name ? `${sender.info.name} (${sender.sub})` : sender.sub;
}

/** One-line JSON preview of an event's data, cut at `max` characters. */
export function previewData(data: unknown, max = 120) {
  if (data === undefined || data === null) return "";
  let text: string;
  try {
    text = typeof data === "string" ? data : JSON.stringify(data);
  } catch {
    text = String(data);
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * History arrives newest page first and older pages are prepended. Returns the
 * items oldest first without repeats, in case a page overlaps.
 */
export function mergeHistoryPages(
  latest: HistoryItem[],
  older: HistoryItem[][],
) {
  const seen = new Set<string>();
  const merged: HistoryItem[] = [];
  for (const items of [...older].reverse().concat([latest])) {
    for (const item of items) {
      if (seen.has(item.seq)) continue;
      seen.add(item.seq);
      merged.push(item);
    }
  }
  return merged.sort((a, b) => {
    const x = BigInt(a.seq);
    const y = BigInt(b.seq);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

export interface QuotaRow {
  label: string;
  /** Today's usage, when the limit is daily. */
  used?: number;
  limit: number;
  unit: string;
  /** 0-100, only for daily limits. */
  percent?: number;
}

/**
 * The limits an operator set for the project, with today's usage against the
 * daily ones. Limits left at the platform default are not listed.
 */
export function quotaRows(
  quota: IGetRealtimeUsageEndpointResponse["quota"],
  today: IRealtimeUsageDayResponse | undefined,
): QuotaRow[] {
  const rows: QuotaRow[] = [];
  const daily = (label: string, limit: number | null, used: number, unit: string) => {
    if (limit === null) return;
    rows.push({
      label,
      used,
      limit,
      unit,
      percent: limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100)),
    });
  };
  daily("Publishes today", quota.dailyPublishes, today?.publishes ?? 0, "publishes");
  daily(
    "Connection time today",
    quota.dailyConnectionMinutes,
    today?.connectionMinutes ?? 0,
    "min",
  );
  if (quota.maxConnections !== null) {
    rows.push({ label: "Concurrent connections", limit: quota.maxConnections, unit: "connections" });
  }
  if (quota.messagesPerSec !== null) {
    rows.push({ label: "Client publishes", limit: quota.messagesPerSec, unit: "per second" });
  }
  if (quota.bytesPerSec !== null) {
    rows.push({ label: "Inbound payload", limit: quota.bytesPerSec, unit: "bytes per second" });
  }
  return rows;
}
