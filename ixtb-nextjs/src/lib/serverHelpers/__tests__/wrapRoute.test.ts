import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { loggerError } = vi.hoisted(() => ({ loggerError: vi.fn() }));

vi.mock("@/src/lib/common/ixtb-loggers", () => ({
  ixtbConsoleLogger: { error: loggerError },
}));

import { wrapRoute } from "../wrapRoute";

describe("wrapRoute request diagnostics", () => {
  beforeEach(() => vi.clearAllMocks());

  it("logs structured failure context and returns the request id", async () => {
    const error = new Error("storage unavailable");
    const handler = wrapRoute(async () => {
      throw error;
    });
    const request = new NextRequest("http://localhost/api/logs?secret=omitted", {
      method: "POST",
      headers: { "x-request-id": "trace-123" },
    });

    const response = await handler(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(500);
    expect(response.headers.get("x-request-id")).toBe("trace-123");
    expect(await response.json()).toEqual({
      message: "Internal Server Error",
      name: "UnknownError",
    });
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "trace-123",
        method: "POST",
        path: "/api/logs",
        status: 500,
        durationMs: expect.any(Number),
        error,
      })
    );
  });

  it("replaces an unsafe request id with a generated id", async () => {
    const handler = wrapRoute(async () => {
      throw new Error("failed");
    });
    const request = new NextRequest("http://localhost/api/test", {
      headers: { "x-request-id": "bad/id" },
    });

    const response = await handler(request, { params: Promise.resolve({}) });

    expect(response.headers.get("x-request-id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(loggerError.mock.calls[0][0].path).toBe("/api/test");
  });
});
