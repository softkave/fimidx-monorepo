import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  getClientTokenById: vi.fn(),
  createServer: vi.fn(),
  connect: vi.fn(),
  handleRequest: vi.fn(),
}));

vi.mock("jsonwebtoken", () => ({ default: { verify: mocks.verify } }));

vi.mock("fimidx-core/serverHelpers/clientToken/encodeClientTokenJWT", () => ({
  getJWTSecret: () => "test-secret",
}));

vi.mock("fimidx-core/serverHelpers/index", () =>
  import("fimidx-core/serverHelpers/clientToken/authenticateClientTokenJWT")
);

vi.mock("fimidx-core/serverHelpers/clientToken/getClientTokens", () => ({
  getClientTokenById: mocks.getClientTokenById,
}));

vi.mock("@/src/lib/serverHelpers/mcp/tools", () => ({
  createFimidxMcpServer: mocks.createServer,
}));

vi.mock("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js", () => ({
  WebStandardStreamableHTTPServerTransport: class {
    constructor(options: unknown) {
      expect(options).toEqual({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
    }
    handleRequest = mocks.handleRequest;
  },
}));

import { DELETE, GET, POST } from "../route";

const clientToken = {
  id: "ct_1",
  createdBy: "user-1",
  projectId: "project-1",
  groupId: "group-1",
};
const jwtContent = {
  id: "ct_1",
  projectId: "project-1",
  groupId: "group-1",
};

function makeRequest(authorization?: string) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: authorization ? { authorization } : undefined,
    body: JSON.stringify({ jsonrpc: "2.0" }),
  });
}

describe("fimidx MCP route authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verify.mockReturnValue(jwtContent);
    mocks.getClientTokenById.mockResolvedValue(clientToken);
    mocks.createServer.mockReturnValue({ connect: mocks.connect });
    mocks.handleRequest.mockResolvedValue(new Response("mcp response", { status: 200 }));
  });

  it("rejects requests without a bearer token", async () => {
    const response = await POST(makeRequest() as never);

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="fimidx"');
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("rejects invalid JWTs", async () => {
    mocks.verify.mockImplementation(() => {
      throw new Error("bad signature");
    });

    const response = await POST(makeRequest("Bearer invalid") as never);

    expect(response.status).toBe(401);
    expect(mocks.getClientTokenById).not.toHaveBeenCalled();
  });

  it("rejects tokens whose client token no longer exists", async () => {
    mocks.getClientTokenById.mockRejectedValue(new Error("not found"));

    const response = await POST(makeRequest("Bearer valid") as never);

    expect(response.status).toBe(401);
    expect(mocks.createServer).not.toHaveBeenCalled();
  });

  it("rejects a JWT scoped to a different project or group", async () => {
    mocks.getClientTokenById.mockResolvedValue({ ...clientToken, groupId: "other-group" });

    const response = await POST(makeRequest("Bearer valid") as never);

    expect(response.status).toBe(401);
    expect(mocks.createServer).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", POST],
    ["GET", GET],
    ["DELETE", DELETE],
  ])("connects an authenticated %s request to stateless MCP transport", async (_method, handler) => {
    const request = makeRequest("Bearer valid");

    const response = await handler(request as never);

    expect(response.status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith("valid", "test-secret", { algorithms: ["HS256"] });
    expect(mocks.getClientTokenById).toHaveBeenCalledWith(jwtContent);
    expect(mocks.createServer).toHaveBeenCalledWith({ clientToken, userId: "user-1" });
    expect(mocks.connect).toHaveBeenCalledOnce();
    expect(mocks.handleRequest).toHaveBeenCalledWith(request);
  });
});
