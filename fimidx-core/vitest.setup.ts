import { closeMongoConnection } from "./src/db/fimidx.mongo.js";
import {
  clearMongoCollections,
  deleteRunOwnedRedisKeys,
  dropRunOwnedMongoDb,
} from "./src/vitest/setup.js";

export async function setup() {
  await clearMongoCollections();
}

export async function teardown() {
  try {
    await dropRunOwnedMongoDb();
    await deleteRunOwnedRedisKeys();
  } finally {
    await closeMongoConnection();
  }
}
