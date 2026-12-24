import jwt from "jsonwebtoken";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { kFimidxPermissions } from "../../../definitions/permission.js";
import { addClientToken } from "../addClientToken.js";
import { authenticateClientTokenJWT } from "../authenticateClientTokenJWT.js";
import { deleteClientTokens } from "../deleteClientTokens.js";
import {
  encodeClientTokenJWT,
  getJWTSecret,
  type IEncodeClientTokenJWTContent,
  kDefaultExpiresAtDuration,
  signClientTokenJWT,
} from "../encodeClientTokenJWT.js";
import { refreshClientTokenJWT } from "../refreshClientTokenJWT.js";
import { createTestSetup } from "./testUtils.js";

describe("client token JWT", () => {
  const { storage, cleanup, testData } = createTestSetup({
    testName: "clientTokenJWT",
  });
  const { projectId, groupId, by, byType } = testData;

  beforeEach(cleanup);
  afterAll(cleanup);

  async function makeToken() {
    const { clientToken } = await addClientToken({
      args: {
        groupId,
        projectId,
        name: `jwt-${Date.now()}-${Math.random()}`,
        permissions: [
          { action: kFimidxPermissions.log.read, target: projectId },
        ],
      },
      by,
      byType,
      storage,
    });
    return clientToken;
  }

  function decode(token: string) {
    return jwt.verify(token, getJWTSecret()) as IEncodeClientTokenJWTContent & {
      iat: number;
      exp: number;
    };
  }

  it("refresh preserves project and group scope", async () => {
    const clientToken = await makeToken();
    const { token, refreshToken } = await encodeClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      args: { id: clientToken.id, refresh: true },
    });

    const auth = await authenticateClientTokenJWT({ token, storage });
    const refreshed = await refreshClientTokenJWT({
      id: clientToken.id,
      refreshToken: refreshToken!,
      jwtContent: auth.jwtContent,
      clientToken: auth.clientToken,
    });

    const content = decode(refreshed.token);
    expect(content.projectId).toBe(projectId);
    expect(content.groupId).toBe(groupId);
    expect(content.refreshToken).toBe(refreshed.refreshToken);
    expect(refreshed.refreshToken).not.toBe(refreshToken);

    // The refreshed token is accepted by the same auth path as the original.
    const reauth = await authenticateClientTokenJWT({
      token: refreshed.token,
      storage,
    });
    expect(reauth.clientToken.id).toBe(clientToken.id);
  });

  it("keeps a 30-day lifetime across refresh", async () => {
    const clientToken = await makeToken();
    const { token, refreshToken } = await encodeClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      args: { id: clientToken.id, refresh: true },
    });
    const original = decode(token);
    const thirtyDaysSec = kDefaultExpiresAtDuration / 1000;
    expect(original.exp - original.iat).toBeGreaterThan(thirtyDaysSec - 5);
    expect(original.exp - original.iat).toBeLessThanOrEqual(thirtyDaysSec);

    const refreshed = await refreshClientTokenJWT({
      id: clientToken.id,
      refreshToken: refreshToken!,
      jwtContent: original,
    });
    const content = decode(refreshed.token);
    expect(content.exp - content.iat).toBeGreaterThan(thirtyDaysSec - 5);
    expect(content.exp - content.iat).toBeLessThanOrEqual(thirtyDaysSec);
  });

  it("rejects a wrong refresh token and tokens without one", async () => {
    const clientToken = await makeToken();
    const { token } = await encodeClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      args: { id: clientToken.id, refresh: true },
    });
    await expect(
      refreshClientTokenJWT({
        id: clientToken.id,
        refreshToken: "nope",
        jwtContent: decode(token),
      })
    ).rejects.toThrow(/Invalid refresh token/);

    const { token: noRefresh } = await encodeClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      args: { id: clientToken.id },
    });
    await expect(
      refreshClientTokenJWT({
        id: clientToken.id,
        refreshToken: "anything",
        jwtContent: decode(noRefresh),
      })
    ).rejects.toThrow(/Invalid refresh token/);
  });

  it("rejects refresh when the loaded client token has a different scope", async () => {
    const clientToken = await makeToken();
    const { token, refreshToken } = await encodeClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      args: { id: clientToken.id, refresh: true },
    });
    await expect(
      refreshClientTokenJWT({
        id: clientToken.id,
        refreshToken: refreshToken!,
        jwtContent: decode(token),
        clientToken: { ...clientToken, projectId: "other-project" },
      })
    ).rejects.toThrow(/Invalid refresh token/);
  });

  it("rejects expired JWTs", async () => {
    const clientToken = await makeToken();
    const token = signClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      duration: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await expect(
      authenticateClientTokenJWT({ token, storage })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("rejects deleted (disabled) client tokens", async () => {
    const clientToken = await makeToken();
    const { token } = await encodeClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId,
      args: { id: clientToken.id, refresh: true },
    });
    await expect(
      authenticateClientTokenJWT({ token, storage })
    ).resolves.toBeTruthy();

    await deleteClientTokens({
      query: { groupId, projectId, id: { eq: clientToken.id } },
      by,
      byType,
      storage,
    });

    await expect(
      authenticateClientTokenJWT({ token, storage })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("rejects tampered and wrongly scoped JWTs", async () => {
    const clientToken = await makeToken();
    const forged = jwt.sign(
      { id: clientToken.id, groupId, projectId },
      "not-the-secret"
    );
    await expect(
      authenticateClientTokenJWT({ token: forged, storage })
    ).rejects.toMatchObject({ statusCode: 401 });

    const wrongProject = signClientTokenJWT({
      id: clientToken.id,
      groupId,
      projectId: "some-other-project",
    });
    await expect(
      authenticateClientTokenJWT({ token: wrongProject, storage })
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});
