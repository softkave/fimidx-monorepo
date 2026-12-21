import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tools: Record<
    string,
    { config: any; handler: (args: any) => Promise<any> }
  > = {};
  return {
    tools,
    getGroups: vi.fn(),
    getProjects: vi.fn(),
    getPermissions: vi.fn(),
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
  getGroups: mocks.getGroups,
  getProjects: mocks.getProjects,
  getPermissions: mocks.getPermissions,
  getLogs: mocks.getLogs,
  getLogFields: mocks.getLogFields,
}));

vi.mock("@/src/lib/serverHelpers/permissions", () => ({
  checkPermissionForClientTokenOrUser: mocks.checkPermission,
}));

vi.mock("fimidx-core/common/logger/fimidx-console-logger", () => ({
  fimidxConsoleLogger: { log: mocks.log },
}));

import { kId0 } from "fimidx-core/definitions/system";
import { createFimidxMcpServer } from "../tools";

const actor = {
  userId: "user-1",
  clientToken: {
    id: "ct_1",
    name: "MCP Debug Token",
    description: "Read-only logs token",
    groupId: "org_1",
    projectId: kId0,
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

  it("registers discovery, introspection, log, and issue reporting tools", () => {
    expect(Object.keys(mocks.tools)).toEqual([
      "whoami",
      "list_orgs",
      "list_projects",
      "list_log_fields",
      "list_logs",
      "realtime_list_rooms",
      "realtime_get_presence",
      "realtime_get_history",
      "realtime_publish",
      "realtime_kick",
      "realtime_delete_subject_events",
      "report_issue",
    ]);
    expect(mocks.tools.list_logs.config.description).toContain(
      "Recommended workflow"
    );
    expect(mocks.tools.list_logs.config.description).toContain(
      "list_log_fields"
    );
    expect(mocks.tools.list_logs.config.inputSchema).toBeDefined();
  });

  it("annotates read-only tools as read-only and report_issue as a non-read-only, open-world write", () => {
    const readOnlyTools = [
      "whoami",
      "list_orgs",
      "list_projects",
      "list_log_fields",
      "list_logs",
      "realtime_list_rooms",
      "realtime_get_presence",
      "realtime_get_history",
    ];
    for (const name of readOnlyTools) {
      expect(mocks.tools[name].config.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
    expect(mocks.tools.report_issue.config.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(mocks.tools.realtime_publish.config.annotations).toMatchObject({
      readOnlyHint: false,
      openWorldHint: true,
    });
    expect(mocks.tools.realtime_kick.config.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(
      mocks.tools.realtime_delete_subject_events.config.annotations
    ).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it("returns token scope, org, accessible projects, and permissions from whoami", async () => {
    mocks.getGroups.mockResolvedValue({
      groups: [
        {
          id: "org_1",
          name: "fimidara",
          description: "Fimidara org",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    mocks.getProjects.mockResolvedValue({
      projects: [
        {
          id: "proj_1",
          name: "fimipost",
          orgId: "org_1",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    mocks.getPermissions.mockResolvedValue({
      permissions: [{ action: "log:read", target: "org_1", granted: true }],
      page: 1,
      limit: 200,
      hasMore: false,
    });

    const result = await mocks.tools.whoami.handler({});
    expect(result.isError).toBeUndefined();
    const payload = JSON.parse(result.content[0].text);
    expect(payload).toMatchObject({
      token: {
        id: "ct_1",
        name: "MCP Debug Token",
        scope: "org",
        orgId: "org_1",
        projectId: null,
      },
      org: { id: "org_1", name: "fimidara" },
      accessibleProjects: [
        { id: "proj_1", name: "fimipost", orgId: "org_1", orgName: "fimidara" },
      ],
      permissions: [{ action: "log:read", target: "org_1", granted: true }],
      hasLogRead: true,
    });
  });

  it("lists accessible orgs with optional name filtering", async () => {
    mocks.getGroups.mockResolvedValue({
      groups: [
        {
          id: "org_1",
          name: "fimidara",
          description: "Main org",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      page: 1,
      limit: 100,
      hasMore: false,
    });

    const result = await mocks.tools.list_orgs.handler({ name: "fimi" });
    expect(mocks.getGroups).toHaveBeenCalledWith({
      args: {
        query: {
          id: { eq: "org_1" },
          name: { like: "fimi" },
        },
        page: undefined,
        limit: undefined,
      },
    });
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      orgs: [{ id: "org_1", name: "fimidara" }],
      hasMore: false,
    });
  });

  it("lists projects with orgName included and supports filtering by orgName and project name", async () => {
    mocks.getGroups.mockResolvedValue({
      groups: [{ id: "org_1", name: "fimidara" }],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    mocks.getProjects.mockResolvedValue({
      projects: [
        {
          id: "proj_1",
          name: "fimipost",
          description: "Email service",
          orgId: "org_1",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      page: 1,
      limit: 100,
      hasMore: false,
    });

    const result = await mocks.tools.list_projects.handler({
      orgName: "fimidara",
      name: "fimipost",
    });

    expect(mocks.getProjects).toHaveBeenCalledWith({
      args: {
        query: { orgId: "org_1", name: { like: "fimipost" } },
        page: undefined,
        limit: undefined,
      },
    });
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      projects: [
        {
          id: "proj_1",
          name: "fimipost",
          orgId: "org_1",
          orgName: "fimidara",
        },
      ],
    });
  });

  it("checks log:read permission and applies default latest-first sorting on list_logs", async () => {
    const logs = {
      logs: [{ id: "log_1", data: { message: "hello" } }],
      page: 1,
      limit: 100,
      hasMore: false,
    };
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
      args: {
        query: { projectId: "project-1" },
        sort: [{ field: "createdAt", direction: "desc" }],
      },
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual(logs);
  });

  it("resolves orgName + projectName, applies since/from/to, and filters by full-text search on list_logs", async () => {
    mocks.getGroups.mockResolvedValue({
      groups: [{ id: "org_1", name: "fimidara" }],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    mocks.getProjects.mockResolvedValue({
      projects: [{ id: "proj_fimipost", name: "fimipost", orgId: "org_1" }],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    mocks.getLogs.mockResolvedValue({
      logs: [
        { id: "log_1", data: { msg: "SMTP connection timeout", level: "error" } },
        { id: "log_2", data: { msg: "Health check ok", level: "info" } },
      ],
      page: 1,
      limit: 100,
      hasMore: false,
    });

    const result = await mocks.tools.list_logs.handler({
      project: "fimidara/fimipost",
      since: "15m",
      search: "timeout",
    });

    expect(mocks.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj_fimipost",
        action: "log:read",
      })
    );
    const getLogsCall = mocks.getLogs.mock.calls[0][0].args;
    expect(getLogsCall.query.projectId).toBe("proj_fimipost");
    expect(typeof getLogsCall.query.createdAt.gte).toBe("number");
    expect(getLogsCall.sort).toEqual([
      { field: "createdAt", direction: "desc" },
    ]);

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.logs).toHaveLength(1);
    expect(parsed.logs[0].id).toBe("log_1");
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

  it("checks permission and returns indexed log fields using orgName + projectName", async () => {
    mocks.getGroups.mockResolvedValue({
      groups: [{ id: "org_1", name: "fimidara" }],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    mocks.getProjects.mockResolvedValue({
      projects: [{ id: "project-3", name: "fimipost", orgId: "org_1" }],
      page: 1,
      limit: 100,
      hasMore: false,
    });
    const fields = {
      fields: [{ id: "field_1", path: "level" }],
      page: 1,
      limit: 100,
      hasMore: false,
    };
    mocks.getLogFields.mockResolvedValue(fields);

    const result = await mocks.tools.list_log_fields.handler({
      orgName: "fimidara",
      projectName: "fimipost",
      query: { path: { eq: "level" } },
    });

    expect(mocks.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-3", action: "log:read" })
    );
    expect(mocks.getLogFields).toHaveBeenCalledWith({
      args: {
        query: { projectId: "project-3", path: { eq: "level" } },
      },
    });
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
      description: expect.stringContaining(
        "The logs tool returned a malformed result."
      ),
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
