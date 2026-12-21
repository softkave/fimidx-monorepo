export interface RealtimeLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/**
 * Structured console logger. Never pass tokens or message payloads in `meta`;
 * log connection lifecycle and errors only.
 */
export function createConsoleLogger(
  base: Record<string, unknown> = {}
): RealtimeLogger {
  const write =
    (level: "info" | "warn" | "error") =>
    (message: string, meta?: Record<string, unknown>) => {
      const line = JSON.stringify({
        level,
        message,
        time: new Date().toISOString(),
        ...base,
        ...meta,
        ...(meta?.error instanceof Error
          ? { error: { name: meta.error.name, message: meta.error.message } }
          : {}),
      });
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else console.log(line);
    };

  return { info: write("info"), warn: write("warn"), error: write("error") };
}

export const silentLogger: RealtimeLogger = {
  info() {},
  warn() {},
  error() {},
};

/** Logs at most `perSecond` lines per key, for noisy lifecycle events. */
export function createSampler(perSecond: number) {
  let windowStart = 0;
  const counts = new Map<string, number>();
  return (key: string) => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      counts.clear();
    }

    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= perSecond;
  };
}
