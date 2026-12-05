import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tools: Record<
    string,
    { config: any; handler: (args: any) => Promise<any> }
  > = {};
  return {
    tools,
    getLogs: vi.fn(),
    getLogFields: vi.fn(),
    checkPermission: vi.fn(),
    log: vi.fn(),
  };
});

vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(
      name: string,
      config: any,
      handler: (args: any) => Promise<any>
    ) {
      mocks.tools[name] = { config, handler };
    }
  },
}));

vi.mock("fimidx-core/serverHelpers/index", () => ({
  getLogs: mocks.getLogs,
  getLogFields: mocks.getLogFields,
}));

vi.mock("@/src/lib/serverHelpers/permissions", () => ({
  checkPermissionForClientTokenOrUser: mocks.checkPermission,
}));

vi.mock("fimidx-core/common/logger/fimidx-console-logger", () => ({
  fimidxConsoleLogger: { log: mocks.log },
}));

import { createFimidxMcpServer } from "../tools";

const actor = {
  userId: "user-1",
  clientToken: {
    id: "ct_1",
    createdBy: "user-1",
  },
} as any;

describe("fimidx MCP tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const name of Object.keys(mocks.tools)) delete mocks.tools[name];
    process.env.CHOREBUDDY_API_TOKEN = "chorebuddy-test-token";
    process.env.CHOREBUDDY_LIST_ID = "list-1";
    delete process.env.CHOREBUDDY_API_URL;
    createFimidxMcpServer(actor);
  });

  it("registers log tools and issue reporting", () => {
    expect(Object.keys(mocks.tools)).toEqual([
      "list_logs",
      "list_log_fields",
      "report_issue",
    ]);
    expect(mocks.tools.list_logs.config.inputSchema).toBeDefined();
  });

  it("checks log:read permission before listing project logs", async () => {
    const logs = { logs: [{ id: "log_1" }], page: 1, limit: 100, hasMore: false };
    mocks.getLogs.mockResolvedValue(logs);

    const result = await mocks.tools.list_logs.handler({
      query: { projectId: "project-1" },
    });

    expect(mocks.checkPermission).toHaveBeenCalledWith({
      userId: "user-1",
      clientToken: actor.clientToken,
      projectId: "project-1",
      action: "log:read",
    });
    expect(mocks.getLogs).toHaveBeenCalledWith({
      args: { query: { projectId: "project-1" } },
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual(logs);
  });

  it("returns a tool error and does not query logs when permission is denied", async () => {
    mocks.checkPermission.mockRejectedValue(new Error("Forbidden"));

    const result = await mocks.tools.list_logs.handler({
      query: { projectId: "project-2" },
    });

    expect(mocks.getLogs).not.toHaveBeenCalled();
    expect(result).toMatchObject({ isError: true });
    expect(result.content[0].text).toBe("Forbidden");
  });

  it("checks permission and returns indexed log fields", async () => {
    const fields = { fields: [{ id: "field_1", path: "level" }], page: 1, limit: 100, hasMore: false };
    mocks.getLogFields.mockResolvedValue(fields);

    const result = await mocks.tools.list_log_fields.handler({
      query: { projectId: "project-3", path: { eq: "level" } },
    });

    expect(mocks.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-3", action: "log:read" })
    );
    expect(mocks.getLogFields).toHaveBeenCalled();
    expect(JSON.parse(result.content[0].text)).toEqual(fields);
  });

  it("submits issue reports to ChoreBuddy and returns its issue id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ id: "chore-1" }, { status: 201 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await mocks.tools.report_issue.handler({
      title: "MCP report issue",
      details: "The logs tool returned a malformed result.",
    });

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://chorebuddy.fimidara.com/api/v1/lists/list-1/chores"
    );
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      headers: {
        Authorization: "Bearer chorebuddy-test-token",
        "Content-Type": "application/json",
      },
      cache: "no-store",
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      title: "MCP report issue",
      description: expect.stringContaining("The logs tool returned a malformed result."),
      tagNames: ["feedback", "mcp"],
    });
    expect(result.content[0].text).toBe(
      JSON.stringify({ ok: true, issueId: "chore-1" })
    );
  });

  it("returns a tool error when ChoreBuddy rejects an issue report", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
    );

    const result = await mocks.tools.report_issue.handler({
      title: "MCP report issue",
      details: "The logs tool returned a malformed result.",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Issue report failed (503)");
  });

  it("returns a clear error when issue reporting is not configured", async () => {
    delete process.env.CHOREBUDDY_API_TOKEN;

    const result = await mocks.tools.report_issue.handler({
      title: "MCP report issue",
      details: "The logs tool returned a malformed result.",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Issue reporting is not configured");
  });
});
