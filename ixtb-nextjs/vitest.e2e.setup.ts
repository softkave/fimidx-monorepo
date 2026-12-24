import { closeMongoConnection } from "fimidx-core/db/fimidx.mongo";
import {
  clearMongoCollections,
  deleteRunOwnedRedisKeys,
} from "fimidx-core/vitest/setup";

export async function setup() {
  await clearMongoCollections();
}

export async function teardown() {
  try {
    await deleteRunOwnedRedisKeys();
  } finally {
    await closeMongoConnection();
  }
}
