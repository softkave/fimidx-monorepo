/**
 * Checks that Mongo and Redis are reachable with the loaded env. Prints host
 * names and the DB name only; never prints credentials.
 *
 * Usage: env-cmd -f .env.test node dist/scripts/checkDeps.js
 */
import { getMongoConfig, getRedisConfig } from "../common/serviceConfig.js";
import { closeMongoConnection, getMongoConnection } from "../db/fimidx.mongo.js";
import { createRedisClient, waitForRedisReady } from "../db/fimidx.redis.js";
import { getUriHosts } from "../vitest/testRun.js";

async function checkMongo() {
  const { uri, dbName } = getMongoConfig();
  const { connection, promise } = getMongoConnection();
  await promise;
  const result = await connection!.db!.admin().ping();
  console.log(
    `Mongo ok (${getUriHosts(uri).join(",")}, db=${dbName}, ping=${result.ok})`
  );
}

async function checkRedis() {
  const { url, keyPrefix } = getRedisConfig();
  const client = createRedisClient({ url, name: "fimidx-check-deps" });
  try {
    await waitForRedisReady(client);
    const pong = await client.ping();
    console.log(
      `Redis ok (${getUriHosts(url).join(",")}, prefix=${keyPrefix}, ping=${pong})`
    );
  } finally {
    client.disconnect();
  }
}

async function main() {
  let failed = false;
  for (const [name, check] of [
    ["Mongo", checkMongo],
    ["Redis", checkRedis],
  ] as const) {
    try {
      await check();
    } catch (error) {
      failed = true;
      console.error(`${name} check failed:`, (error as Error).message);
    }
  }

  await closeMongoConnection();
  process.exit(failed ? 1 : 0);
}

void main();
