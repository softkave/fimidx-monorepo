import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeCallback } from "../executeCallback.js";
import {
  __getTimeoutPackerStateForTests,
  __resetTimeoutPackerForTests,
  packTimeout,
  unpackTimeout,
} from "../timeoutPacker.js";

vi.mock("../executeCallback.js", () => ({
  executeCallback: vi.fn(async () => undefined),
}));

describe("timeoutPacker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetTimeoutPackerForTests();
    vi.mocked(executeCallback).mockClear();
  });

  afterEach(() => {
    __resetTimeoutPackerForTests();
    vi.useRealTimers();
  });

  it("packs multiple ids in the same second into one bucket", () => {
    const base = Date.now() + 5_000;
    packTimeout({ id: "a", dueAtMs: base + 100 });
    packTimeout({ id: "b", dueAtMs: base + 200 });

    const state = __getTimeoutPackerStateForTests();
    expect(state.bucketCount).toBe(1);
    expect(state.idCount).toBe(2);
    expect(state.hasWakeHandle).toBe(true);
  });

  it("does not fire removed ids", async () => {
    const dueAtMs = Date.now() + 2_000;
    packTimeout({ id: "keep", dueAtMs });
    packTimeout({ id: "drop", dueAtMs: dueAtMs + 50 });
    unpackTimeout("drop");

    await vi.advanceTimersByTimeAsync(3_000);
    expect(executeCallback).toHaveBeenCalledWith({ callbackId: "keep" });
    expect(executeCallback).not.toHaveBeenCalledWith({ callbackId: "drop" });
  });

  it("fires past-due ids immediately", async () => {
    packTimeout({ id: "past", dueAtMs: Date.now() - 1_000 });
    await Promise.resolve();
    expect(executeCallback).toHaveBeenCalledWith({ callbackId: "past" });
  });

  it("advances across buckets", async () => {
    const now = Date.now();
    packTimeout({ id: "first", dueAtMs: now + 1_500 });
    packTimeout({ id: "second", dueAtMs: now + 3_500 });

    await vi.advanceTimersByTimeAsync(2_100);
    expect(executeCallback).toHaveBeenCalledWith({ callbackId: "first" });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(executeCallback).toHaveBeenCalledWith({ callbackId: "second" });
  });
});
