import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../route";

// Keep the real MCP registration, schema conversion and stateless transport.
const mocks = vi.hoisted(() => ({
  getLogs: vi.fn(),
  checkPermission: vi.fn(),
}));

vi.mock("fimidx-core/serverHelpers/index", () => ({
  authenticateClientTokenJWT: async () => ({
    clientToken: { id: "ct_1", createdBy: "user-1", projectId: "project-1" },
  }),
  getLogs: mocks.getLogs,
}));
vi.mock("fimidx-core/common/logger/fimidx-console-logger", () => ({
  fimidxConsoleLogger: { log: vi.fn() },
}));
vi.mock("@/src/lib/serverHelpers/permissions", () => ({
  checkPermissionForClientTokenOrUser: mocks.checkPermission,
}));
vi.mock("@/src/lib/endpoints/external/realtime/realtimeOperations", () => ({}));

async function rpc(method: string, params: Record<string, unknown>) {
  const response = await POST(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer test",
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.error).toBeUndefined();
  return body.result;
}

function listLogs(query: Record<string, unknown> = {}) {
  return rpc("tools/call", {
    name: "list_logs",
    arguments: { projectId: "project-1", query, limit: 1 },
  });
}

describe("list_logs over MCP", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getLogs.mockResolvedValue({ logs: [], hasMore: false });
  });

  it("advertises both ranges with a single items schema Codex can parse", async () => {
    const { tools } = await rpc("tools/list", {});
    const tool = tools.find(
      (item: { name: string }) => item.name === "list_logs"
    );
    const fields = tool.inputSchema.properties.query.properties;
    expect(fields.logsQuery.maxItems).toBe(100);
    const between = fields.logsQuery.items.anyOf.find(
      (item: { properties: { op: { const: string } } }) =>
        item.properties.op.const === "between"
    );
    for (const range of [
      fields.createdAt.properties.between,
      between.properties.value,
    ]) {
      expect(range).toMatchObject({ type: "array", minItems: 2, maxItems: 2 });
      expect(Array.isArray(range.items)).toBe(false);
      expect(range.items).toEqual(expect.any(Object));
    }
  });

  it("allows an ordinary read and forwards both range filters unchanged", async () => {
    const query = {
      createdAt: { between: ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"] },
      logsQuery: [{ field: "latency", op: "between", value: [0, 100] }],
    };
    for (const filters of [{}, query]) {
      const result = await listLogs(filters);
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(result.content[0].text).logs).toEqual([]);
      expect(mocks.getLogs).toHaveBeenLastCalledWith({
        args: {
          query: { projectId: "project-1", ...filters },
          limit: 1,
          sort: [{ field: "createdAt", direction: "desc" }],
        },
      });
    }
  });

  it.each([[1], [1, 2, 3], [true, 2]].map((bounds) => ({ bounds })))(
    "rejects invalid bounds $bounds in both filters",
    async ({ bounds }) => {
      for (const query of [
        { createdAt: { between: bounds } },
        { logsQuery: [{ field: "latency", op: "between", value: bounds }] },
      ]) {
        expect((await listLogs(query)).isError).toBe(true);
      }
      expect(mocks.getLogs).not.toHaveBeenCalled();
    }
  );

  it("still requires log:read on the selected project", async () => {
    mocks.checkPermission.mockRejectedValueOnce(new Error("Forbidden"));
    expect((await listLogs()).isError).toBe(true);
    expect(mocks.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({ action: "log:read", projectId: "project-1" })
    );
    expect(mocks.getLogs).not.toHaveBeenCalled();
  });
});
