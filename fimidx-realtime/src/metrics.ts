import { monitorEventLoopDelay } from "node:perf_hooks";

type Labels = Record<string, string>;

/**
 * Minimal Prometheus registry. Labels must be low-cardinality: never project,
 * room, user or connection IDs.
 */
export class RealtimeMetrics {
  private readonly counters = new Map<string, Map<string, number>>();
  private readonly gauges = new Map<string, () => number>();
  private readonly help = new Map<string, string>();
  private readonly loopDelay = monitorEventLoopDelay({ resolution: 20 });
  private readonly loopWindow: NodeJS.Timeout;
  private loopLagSeconds = 0;

  constructor() {
    this.loopDelay.enable();
    // The histogram is cumulative, so a startup spike would never fade. Report
    // the p99 of the last 10 seconds instead.
    this.loopWindow = setInterval(() => this.rollLoopWindow(), 10_000);
    this.loopWindow.unref();
    this.gauge("realtime_event_loop_lag_seconds", "Event loop delay p99 over the last 10s", () =>
      Math.max(this.loopLagSeconds, this.currentLoopLag())
    );
    this.gauge("realtime_process_heap_bytes", "Heap used", () =>
      process.memoryUsage().heapUsed
    );
    this.gauge("realtime_process_rss_bytes", "Resident set size", () =>
      process.memoryUsage().rss
    );
  }

  inc(name: string, labels: Labels = {}, by = 1) {
    let series = this.counters.get(name);
    if (!series) {
      series = new Map();
      this.counters.set(name, series);
    }

    const key = labelKey(labels);
    series.set(key, (series.get(key) ?? 0) + by);
  }

  get(name: string, labels: Labels = {}) {
    return this.counters.get(name)?.get(labelKey(labels)) ?? 0;
  }

  gauge(name: string, help: string, read: () => number) {
    this.gauges.set(name, read);
    this.help.set(name, help);
  }

  render() {
    const lines: string[] = [];
    for (const [name, series] of this.counters) {
      lines.push(`# TYPE ${name} counter`);
      for (const [labels, value] of series) {
        lines.push(`${name}${labels} ${value}`);
      }
    }

    for (const [name, read] of this.gauges) {
      lines.push(`# HELP ${name} ${this.help.get(name)}`);
      lines.push(`# TYPE ${name} gauge`);
      lines.push(`${name} ${read()}`);
    }

    return `${lines.join("\n")}\n`;
  }

  private currentLoopLag() {
    const p99 = this.loopDelay.percentile(99);
    return Number.isNaN(p99) || p99 > 1e15 ? 0 : p99 / 1e9;
  }

  private rollLoopWindow() {
    this.loopLagSeconds = this.currentLoopLag();
    this.loopDelay.reset();
  }

  close() {
    clearInterval(this.loopWindow);
    this.loopDelay.disable();
  }
}

function labelKey(labels: Labels) {
  const entries = Object.entries(labels);
  if (!entries.length) return "";
  return `{${entries
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, "_")}"`)
    .join(",")}}`;
}
