import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AddCallbackEndpointArgs } from "../../../definitions/callback.js";
import { kObjTags } from "../../../definitions/obj.js";
import { createDefaultStorage } from "../../../storage/config.js";
import type { IObjStorage } from "../../../storage/types.js";
import { addCallback } from "../addCallback.js";
import { addCallbackExecution } from "../addCallbackExecution.js";
import { getCallbackById } from "../getCallbackById.js";
import { updateCallbacks } from "../updateCallbacks.js";

const defaultProjectId = "test-project-updateCallbacks";
const defaultGroupId = "test-group-updateCallbacks";
const defaultBy = "tester";
const defaultByType = "user";

let testCounter = 0;

function makeAddCallbackArgs(
  overrides: Partial<AddCallbackEndpointArgs> = {}
): AddCallbackEndpointArgs {
  testCounter++;
  return {
    projectId: defaultProjectId,
    url: "https://example.com/webhook",
    method: "POST",
    name: `Update CB ${testCounter}_${Date.now()}`,
    ...overrides,
  };
}

describe("updateCallbacks + execution counts", () => {
  let storage: IObjStorage;

  beforeAll(() => {
    storage = createDefaultStorage();
  });

  beforeEach(async () => {
    await storage.bulkDelete({
      query: { metaQuery: { projectId: { eq: defaultProjectId } } },
      tag: kObjTags.callback,
      deletedBy: defaultBy,
      deletedByType: defaultByType,
      deleteMany: true,
      hardDelete: true,
    });
    await storage.bulkDelete({
      query: { metaQuery: { projectId: { eq: defaultProjectId } } },
      tag: kObjTags.callbackExecution,
      deletedBy: defaultBy,
      deletedByType: defaultByType,
      deleteMany: true,
      hardDelete: true,
    });
  });

  afterEach(async () => {
    await storage.bulkDelete({
      query: { metaQuery: { projectId: { eq: defaultProjectId } } },
      tag: kObjTags.callback,
      deletedBy: defaultBy,
      deletedByType: defaultByType,
      deleteMany: true,
      hardDelete: true,
    });
  });

  it("updates url and name", async () => {
    const created = await addCallback({
      args: makeAddCallbackArgs(),
      projectId: defaultProjectId,
      groupId: defaultGroupId,
      by: defaultBy,
      byType: defaultByType,
      storage,
    });

    expect(created.signingSecret).toBeTruthy();
    expect(created.executionCount).toBe(0);

    const { callback } = await updateCallbacks({
      args: {
        query: { projectId: defaultProjectId, id: { eq: created.id } },
        update: {
          name: "Renamed",
          url: "https://example.com/updated",
        },
      },
      by: defaultBy,
      byType: defaultByType,
      storage,
    });

    expect(callback?.name).toBe("Renamed");
    expect(callback?.url).toBe("https://example.com/updated");
  });

  it("rotates signing secret", async () => {
    const created = await addCallback({
      args: makeAddCallbackArgs(),
      projectId: defaultProjectId,
      groupId: defaultGroupId,
      by: defaultBy,
      byType: defaultByType,
      storage,
    });

    const { callback } = await updateCallbacks({
      args: {
        query: { projectId: defaultProjectId, id: { eq: created.id } },
        update: { rotateSigningSecret: true },
      },
      by: defaultBy,
      byType: defaultByType,
      storage,
    });

    expect(callback?.signingSecret).toBeTruthy();
    expect(callback?.signingSecret).not.toBe(created.signingSecret);
  });

  it("bumps execution counts on addCallbackExecution", async () => {
    const created = await addCallback({
      args: makeAddCallbackArgs(),
      projectId: defaultProjectId,
      groupId: defaultGroupId,
      by: defaultBy,
      byType: defaultByType,
      storage,
    });

    await addCallbackExecution({
      projectId: defaultProjectId,
      groupId: defaultGroupId,
      callbackId: created.id,
      error: null,
      responseHeaders: { "content-type": "application/json" },
      responseBody: '{"ok":true}',
      responseStatusCode: 200,
      executedAt: new Date(),
      clientTokenId: defaultBy,
      storage,
    });

    await addCallbackExecution({
      projectId: defaultProjectId,
      groupId: defaultGroupId,
      callbackId: created.id,
      error: "boom",
      responseHeaders: null,
      responseBody: null,
      responseStatusCode: null,
      executedAt: new Date(),
      clientTokenId: defaultBy,
      storage,
    });

    const refreshed = await getCallbackById({
      callbackId: created.id,
      storage,
    });

    expect(refreshed?.executionCount).toBe(2);
    expect(refreshed?.successCount).toBe(1);
    expect(refreshed?.errorCount).toBe(1);
  });
});
