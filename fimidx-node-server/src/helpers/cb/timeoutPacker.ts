import {kPromiseStore} from '../../ctx/promiseStore.js';
import {executeCallback} from './executeCallback.js';

/** Floor due times into 1-second buckets so many timeouts share one wake timer. */
export const kTimeoutPackBucketMs = 1000;

type Bucket = {
  dueAtMs: number;
  ids: Set<string>;
};

const buckets = new Map<number, Bucket>();
/** id → dueAtMs */
const idToDueAt = new Map<string, number>();
let wakeHandle: NodeJS.Timeout | null = null;
let earliestBucketKey: number | null = null;

function bucketKey(dueAtMs: number): number {
  return Math.floor(dueAtMs / kTimeoutPackBucketMs);
}

function clearWake() {
  if (wakeHandle) {
    clearTimeout(wakeHandle);
    wakeHandle = null;
  }
}

function scheduleWake() {
  clearWake();
  if (buckets.size === 0) {
    earliestBucketKey = null;
    return;
  }

  let minKey = Infinity;
  for (const key of buckets.keys()) {
    if (key < minKey) minKey = key;
  }
  earliestBucketKey = minKey;
  const bucket = buckets.get(minKey);
  if (!bucket) {
    earliestBucketKey = null;
    return;
  }

  const delay = Math.max(0, bucket.dueAtMs - Date.now());
  wakeHandle = setTimeout(() => {
    wakeHandle = null;
    drainDue();
  }, delay);
}

function drainDue() {
  const now = Date.now();
  const dueIds: string[] = [];

  for (const [key, bucket] of [...buckets.entries()]) {
    if (bucket.dueAtMs > now) {
      continue;
    }
    for (const id of bucket.ids) {
      dueIds.push(id);
      idToDueAt.delete(id);
    }
    buckets.delete(key);
  }

  for (const id of dueIds) {
    kPromiseStore.callAndForget(() => executeCallback({callbackId: id}));
  }

  scheduleWake();
}

export function packTimeout(params: {id: string; dueAtMs: number}) {
  // Replace existing packing for this id.
  unpackTimeout(params.id);

  const dueAtMs = params.dueAtMs;
  if (dueAtMs <= Date.now()) {
    kPromiseStore.callAndForget(() =>
      executeCallback({callbackId: params.id}),
    );
    return;
  }

  const key = bucketKey(dueAtMs);
  let bucket = buckets.get(key);
  if (!bucket) {
    // Use bucket start + 1s as the shared wake time (end of bucket).
    bucket = {
      dueAtMs: (key + 1) * kTimeoutPackBucketMs,
      ids: new Set(),
    };
    buckets.set(key, bucket);
  }
  bucket.ids.add(params.id);
  idToDueAt.set(params.id, dueAtMs);

  if (earliestBucketKey === null || key <= earliestBucketKey) {
    scheduleWake();
  }
}

export function unpackTimeout(id: string) {
  const dueAtMs = idToDueAt.get(id);
  if (dueAtMs === undefined) {
    return;
  }
  idToDueAt.delete(id);
  const key = bucketKey(dueAtMs);
  const bucket = buckets.get(key);
  if (!bucket) {
    return;
  }
  bucket.ids.delete(id);
  if (bucket.ids.size === 0) {
    buckets.delete(key);
    if (earliestBucketKey === key) {
      scheduleWake();
    }
  }
}

/** Test helpers */
export function __resetTimeoutPackerForTests() {
  clearWake();
  buckets.clear();
  idToDueAt.clear();
  earliestBucketKey = null;
}

export function __getTimeoutPackerStateForTests() {
  return {
    bucketCount: buckets.size,
    idCount: idToDueAt.size,
    earliestBucketKey,
    hasWakeHandle: wakeHandle !== null,
    bucketSizes: [...buckets.entries()].map(([key, b]) => ({
      key,
      size: b.ids.size,
      dueAtMs: b.dueAtMs,
    })),
  };
}
