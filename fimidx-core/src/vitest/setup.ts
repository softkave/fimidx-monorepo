import { exec } from "child_process";
import { fimidaraAddRootnameToPath } from "fimidara";
import { promisify } from "util";
import { getMongoConnection } from "../db/fimidx.mongo.js";
import { createRedisClient } from "../db/fimidx.redis.js";
import {
  getFimidaraEndpoints,
  getFimidaraRootname,
  getFimidaraSourceMapsFolderpath,
} from "../serverHelpers/fimidara/fimidaraClient.js";
import {
  assertRunOwnedMongoDb,
  assertRunOwnedRedisPrefix,
  assertTestMode,
  UnsafeTestCleanupError,
} from "./testRun.js";

async function getRunOwnedDb() {
  const { connection, promise } = await getMongoConnection();
  await promise;
  const db = connection?.db;
  if (!db) {
    throw new Error("Mongo connection not found");
  }

  assertRunOwnedMongoDb(db.databaseName);
  return db;
}

/**
 * Drops every collection in the run-owned Mongo DB. Refuses to run outside
 * test mode, against unapproved hosts or against any other DB.
 */
export async function clearMongoCollections() {
  const db = await getRunOwnedDb();
  console.log(`Clearing Mongo collections in ${db.databaseName}`);
  const collections = await db.listCollections().toArray();
  for (const collection of collections) {
    await db.collection(collection.name).drop(); // eslint-disable-line no-await-in-loop
  }

  console.log("Done clearing Mongo collections");
}

/** Drops the run-owned Mongo DB. Only for DBs created per run. */
export async function dropRunOwnedMongoDb() {
  const db = await getRunOwnedDb();
  await db.dropDatabase();
}

/**
 * Deletes only keys under the run-owned Redis prefix. Never flushes the shared
 * server. Returns the number of keys deleted.
 */
export async function deleteRunOwnedRedisKeys() {
  const prefix = assertRunOwnedRedisPrefix();
  const client = createRedisClient({
    name: "fimidx-test-cleanup",
    enableOfflineQueue: true,
  });

  try {
    let cursor = "0";
    let deleted = 0;
    do {
      const [next, keys] = await client.scan(
        cursor,
        "MATCH",
        `${prefix}*`,
        "COUNT",
        500
      );
      cursor = next;
      const owned = keys.filter((key) => key.startsWith(prefix));
      if (owned.length !== keys.length) {
        throw new UnsafeTestCleanupError("SCAN returned keys outside prefix");
      }

      if (owned.length) {
        deleted += await client.unlink(...owned);
      }
    } while (cursor !== "0");

    return deleted;
  } finally {
    await client.quit().catch(() => client.disconnect());
  }
}

const promisifiedExec = promisify(exec);
export async function runMigrationsForSQLDbsUsingShell() {
  const commands: string[] = [];
  for (const command of commands) {
    console.log(`Running ${command}`);
    const result = await promisifiedExec(command);
    if (result.stderr) {
      console.error(result.stderr);
    }

    console.log(result.stdout);
    console.log(`Done running ${command}`);
  }
}

/** Deletes only this run's fimidara source maps subtree. */
export async function cleanupFimidaraSourceMapsFolder() {
  const runId = assertTestMode();
  const rootname = getFimidaraRootname();
  const sourceMapsFolderpath = getFimidaraSourceMapsFolderpath();
  if (!sourceMapsFolderpath.includes(runId)) {
    throw new UnsafeTestCleanupError(
      `fimidara folder "${sourceMapsFolderpath}" is not owned by run ${runId}`
    );
  }

  const endpoints = getFimidaraEndpoints();
  const folderpath = fimidaraAddRootnameToPath(sourceMapsFolderpath, [
    rootname,
  ]);
  try {
    await endpoints.folders.deleteFolder({ folderpath });
    console.log(
      `Successfully cleaned up fimidara source maps folderpath ${folderpath}`,
    );
  } catch (error: unknown) {
    console.error(
      `Failed to clean up fimidara source maps folderpath ${folderpath}`,
      error,
    );
  }
}
