import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { kFimidxPermissions } from "../../../definitions/permission.js";
import { kId0 } from "../../../definitions/system.js";
import { addClientToken } from "../addClientToken.js";
import { checkClientTokenPermissions } from "../checkClientTokenPermissions.js";
import { getClientTokenById, getClientTokens } from "../getClientTokens.js";
import { updateClientTokens } from "../updateClientTokens.js";
import { createTestSetup } from "./testUtils.js";

describe("org-wide clientToken integration", () => {
  const { storage, cleanup, testData } = createTestSetup({
    testName: "orgWideClientToken",
  });

  const { groupId, by, byType } = testData;

  afterAll(async () => {
    await cleanup();
  });

  beforeEach(async () => {
    await cleanup();
  });

  afterEach(async () => {
    await cleanup();
  });

  it("creates, fetches, and checks all-projects org-wide token when projectId is omitted", async () => {
    const { clientToken } = await addClientToken({
      args: {
        groupId,
        name: "Org-wide All Projects Token",
        permissions: [
          { action: kFimidxPermissions.log.read, target: groupId },
          { action: kFimidxPermissions.log.ingest, target: groupId },
        ],
      },
      by,
      byType,
      storage,
    });

    expect(clientToken.projectId).toBe(kId0);
    expect(clientToken.groupId).toBe(groupId);
    expect(clientToken.permissions).toHaveLength(2);

    const fetched = await getClientTokenById({
      id: clientToken.id,
      groupId,
      storage,
    });
    expect(fetched.id).toBe(clientToken.id);
    expect(fetched.projectId).toBe(kId0);

    const { clientTokens } = await getClientTokens({
      args: {
        query: {
          groupId,
          id: { eq: clientToken.id },
        },
        includePermissions: true,
      },
      storage,
    });
    expect(clientTokens).toHaveLength(1);
    expect(clientTokens[0].permissions).toHaveLength(2);

    const { results } = await checkClientTokenPermissions({
      args: {
        query: {
          groupId,
          clientTokenId: clientToken.id,
        },
        items: [
          {
            entity: clientToken.id,
            action: kFimidxPermissions.log.read,
            target: groupId,
          },
          {
            entity: clientToken.id,
            action: kFimidxPermissions.project.delete,
            target: groupId,
          },
        ],
      },
      storage,
    });

    expect(results[0].isPermitted).toBe(true);
    expect(results[1].isPermitted).toBe(false);
  });

  it("supports per-project permissions and updating org-wide token permissions", async () => {
    const projectA = `${groupId}-project-a`;
    const projectB = `${groupId}-project-b`;

    const { clientToken } = await addClientToken({
      args: {
        groupId,
        name: "Org-wide Per-Project Token",
        permissions: [
          { action: kFimidxPermissions.log.read, target: projectA },
        ],
      },
      by,
      byType,
      storage,
    });

    const initialCheck = await checkClientTokenPermissions({
      args: {
        query: {
          projectId: kId0,
          groupId,
          clientTokenId: clientToken.id,
        },
        items: [
          {
            entity: clientToken.id,
            action: kFimidxPermissions.log.read,
            target: projectA,
          },
          {
            entity: clientToken.id,
            action: kFimidxPermissions.log.read,
            target: projectB,
          },
        ],
      },
      storage,
    });

    expect(initialCheck.results[0].isPermitted).toBe(true);
    expect(initialCheck.results[1].isPermitted).toBe(false);

    await updateClientTokens({
      args: {
        query: {
          groupId,
          id: { eq: clientToken.id },
        },
        update: {
          removeAllPermissions: true,
          addPermissions: [
            { action: kFimidxPermissions.log.ingest, target: projectB },
          ],
        },
      },
      by,
      byType,
      storage,
    });

    const updatedCheck = await checkClientTokenPermissions({
      args: {
        query: {
          groupId,
          clientTokenId: clientToken.id,
        },
        items: [
          {
            entity: clientToken.id,
            action: kFimidxPermissions.log.read,
            target: projectA,
          },
          {
            entity: clientToken.id,
            action: kFimidxPermissions.log.ingest,
            target: projectB,
          },
        ],
      },
      storage,
    });

    expect(updatedCheck.results[0].isPermitted).toBe(false);
    expect(updatedCheck.results[1].isPermitted).toBe(true);
  });
});
