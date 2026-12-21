import { parseArgs } from "node:util";
import { closeMongoConnection } from "fimidx-core/db/fimidx.mongo";
import { closeSharedRedisClient } from "fimidx-core/db/fimidx.redis";
import { kEmptyRealtimeQuota } from "fimidx-core/definitions/realtime";
import {
  getRealtimeQuota,
  setRealtimeQuota,
} from "fimidx-core/serverHelpers/realtime/realtimeQuota";

/**
 * Operator tool for per-project realtime quotas. Project members can't change
 * their own limits, so this runs where the operator has Mongo and Redis.
 *
 *   quota get <projectId>
 *   quota set <projectId> [--max-connections N] [--messages-per-sec N]
 *       [--bytes-per-sec N] [--daily-publishes N] [--daily-connection-minutes N]
 *   quota clear <projectId>
 *
 * `set` replaces the whole quota: flags you leave out go back to the platform
 * default. Running nodes pick the change up within seconds.
 */
const usage = "Usage: quota <get|set|clear> <projectId> [flags]";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "max-connections": { type: "string" },
    "messages-per-sec": { type: "string" },
    "bytes-per-sec": { type: "string" },
    "daily-publishes": { type: "string" },
    "daily-connection-minutes": { type: "string" },
  },
});

const [command, projectId] = positionals;

function num(value: string | undefined, name: string) {
  if (value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`--${name} must be a number`);
  return parsed;
}

async function main() {
  if (!projectId || !["get", "set", "clear"].includes(command)) {
    console.error(usage);
    return 2;
  }

  if (command === "get") {
    console.log(JSON.stringify(await getRealtimeQuota({ projectId }), null, 2));
    return 0;
  }

  const quota =
    command === "clear"
      ? { ...kEmptyRealtimeQuota }
      : {
          maxConnections: num(values["max-connections"], "max-connections"),
          messagesPerSec: num(values["messages-per-sec"], "messages-per-sec"),
          bytesPerSec: num(values["bytes-per-sec"], "bytes-per-sec"),
          dailyPublishes: num(values["daily-publishes"], "daily-publishes"),
          dailyConnectionMinutes: num(
            values["daily-connection-minutes"],
            "daily-connection-minutes",
          ),
        };
  console.log(
    JSON.stringify(await setRealtimeQuota({ projectId, quota }), null, 2),
  );
  return 0;
}

let code = 1;
try {
  code = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
} finally {
  await closeSharedRedisClient().catch(() => undefined);
  await closeMongoConnection();
}
process.exit(code);
