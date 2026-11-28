import { beforeAll, describe, expect, it, vi } from "vitest";
import { OwnServerError } from "fimidx-core/common/error";
import { kMemberStatus } from "fimidx-core/definitions/member";
import { kByTypes } from "fimidx-core/definitions/other";
import { kFimidxPermissions } from "fimidx-core/definitions/permission";
import { kId0 } from "fimidx-core/definitions/system";
import {
  addGroup,
  addMember,
  addProject,
} from "fimidx-core/serverHelpers/index";

const { addCb, updateCb } = vi.hoisted(() => ({
  addCb: vi.fn(),
  updateCb: vi.fn(),
}));

vi.mock("../../../../serverHelpers/nodeServerCallbacks", () => ({
  callNodeServerAddCallback: (...args: unknown[]) => addCb(...args),
  callNodeServerDeleteCallbacks: vi.fn(),
  callNodeServerUpdateCallback: (...args: unknown[]) => updateCb(...args),
}));

vi.mock("../../../utils/sanitizeKId0", () => ({
  sanitizeAddCallbackInput: vi.fn(),
  sanitizeUpdateCallbacksInput: vi.fn(),
  sanitizeDeleteCallbacksInput: vi.fn(),
  sanitizeGetCallbacksInput: vi.fn(),
}));

import { addCallbackEndpoint } from "../addCallbackEndpoint";
import { getCallbackExecutionsEndpoint } from "../getCallbackExecutionsEndpoint";
import { getCallbacksEndpoint } from "../getCallbacksEndpoint";
import { updateCallbacksEndpoint } from "../updateCallbacksEndpoint";

const userId = "callback-endpoint-test-user";
const userEmail = "callback-endpoint@example.com";

function mockReq(body: unknown) {
  return {
    json: async () => body,
  } as never;
}

function mockSession() {
  return {
    userId,
    clientToken: undefined,
    getBy: () => ({ by: userId, byType: kByTypes.user }),
  } as never;
}

describe("callback endpoints (real DB, mock node-server)", () => {
  let orgId: string;
  let projectId: string;

  beforeAll(async () => {
    const { group } = await addGroup({
      args: {
        projectId: kId0,
        name: `Org ${Date.now()}`,
        description: "test",
      },
      by: userId,
      byType: kByTypes.user,
      groupId: kId0,
    });
    orgId = group.id;

    await addMember({
      args: {
        projectId: kId0,
        groupId: orgId,
        meta: {
          userId,
          status: kMemberStatus.accepted,
          statusUpdatedAt: new Date().toISOString(),
          email: userEmail,
          name: "Test",
        },
        permissions: [{ action: kFimidxPermissions.wildcard, target: orgId }],
      },
      by: userId,
      byType: kByTypes.user,
    });

    const { project } = await addProject({
      args: {
        orgId,
        name: `Project ${Date.now()}`,
        description: "test",
      },
      by: userId,
      byType: kByTypes.user,
    });
    projectId = project.id;
  }, 60_000);

  it("addCallbackEndpoint calls node-server with project orgId", async () => {
    vi.clearAllMocks();
    const fakeCallback = {
      id: "cb-1",
      projectId,
      name: "cb",
      signingSecret: "sec",
    };
    addCb.mockResolvedValue(fakeCallback);

    const result = await addCallbackEndpoint({
      req: mockReq({
        projectId,
        url: "https://example.com/h",
        method: "POST",
        name: "cb",
        timeout: new Date(Date.now() + 60_000).toISOString(),
      }),
      ctx: { params: Promise.resolve({}) },
      session: mockSession(),
    });

    expect(addCb).toHaveBeenCalled();
    expect(addCb.mock.calls[0][0].groupId).toBe(orgId);
    expect(addCb.mock.calls[0][0].clientTokenId).toBe(userId);
    expect(result.callback).toEqual(fakeCallback);
  });

  it("getCallbacksEndpoint lists callbacks", async () => {
    const result = await getCallbacksEndpoint({
      req: mockReq({
        query: { projectId },
        page: 1,
        limit: 10,
      }),
      ctx: { params: Promise.resolve({}) },
      session: mockSession(),
    });

    expect(Array.isArray(result.callbacks)).toBe(true);
    expect(typeof result.hasMore).toBe("boolean");
  });

  it("updateCallbacksEndpoint proxies to node-server", async () => {
    vi.clearAllMocks();
    updateCb.mockResolvedValue({
      callback: { id: "cb-1", name: "updated" },
    });

    const result = await updateCallbacksEndpoint({
      req: mockReq({
        query: { projectId, id: { eq: "cb-1" } },
        update: { name: "updated" },
      }),
      ctx: { params: Promise.resolve({ callbackId: "cb-1" }) },
      session: mockSession(),
    });

    expect(updateCb).toHaveBeenCalled();
    expect(result.success).toBe(true);
  });

  it("getCallbackExecutionsEndpoint 404s for missing callback", async () => {
    await expect(
      getCallbackExecutionsEndpoint({
        req: mockReq({ callbackId: "missing-cb-id", page: 1, limit: 10 }),
        ctx: { params: Promise.resolve({}) },
        session: mockSession(),
      })
    ).rejects.toBeInstanceOf(OwnServerError);
  });
});
