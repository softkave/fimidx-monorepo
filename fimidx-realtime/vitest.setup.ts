import { closeMongoConnection } from "fimidx-core/db/fimidx.mongo";
import {
  clearMongoCollections,
  deleteRunOwnedRedisKeys,
  dropRunOwnedMongoDb,
} from "fimidx-core/vitest/setup";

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
