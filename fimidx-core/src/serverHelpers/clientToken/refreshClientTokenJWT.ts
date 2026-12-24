import assert from "assert";
import { timingSafeEqual } from "crypto";
import { OwnServerError } from "../../common/error.js";
import type { IClientToken } from "../../definitions/clientToken.js";
import {
  type IEncodeClientTokenJWTContent,
  makeClientTokenRefreshToken,
  signClientTokenJWT,
} from "./encodeClientTokenJWT.js";

function isSameSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Re-signs a verified, unexpired client token JWT with a new refresh token.
 *
 * Callers must pass `jwtContent` from `jwt.verify` and the client token loaded
 * for it, so expired, tampered and deleted credentials are rejected before
 * this runs. Project and group scope and the original lifetime are preserved.
 * Refreshing expired tokens needs an independent refresh credential and is
 * intentionally not supported here.
 */
export async function refreshClientTokenJWT(params: {
  /** Kept for backwards compatibility; must match `jwtContent.id`. */
  id: string;
  refreshToken: string;
  jwtContent: IEncodeClientTokenJWTContent;
  clientToken?: Pick<IClientToken, "id" | "projectId" | "groupId">;
}) {
  const { id, refreshToken: oldRefreshToken, jwtContent, clientToken } = params;
  const unauthorized = new OwnServerError("Invalid refresh token", 401);

  assert.ok(jwtContent.refreshToken, unauthorized);
  assert.ok(isSameSecret(oldRefreshToken, jwtContent.refreshToken), unauthorized);
  assert.ok(id === jwtContent.id, unauthorized);
  assert.ok(jwtContent.projectId && jwtContent.groupId, unauthorized);

  if (clientToken) {
    assert.ok(clientToken.id === jwtContent.id, unauthorized);
    assert.ok(clientToken.projectId === jwtContent.projectId, unauthorized);
    assert.ok(clientToken.groupId === jwtContent.groupId, unauthorized);
  }

  const refreshToken = makeClientTokenRefreshToken();
  const token = signClientTokenJWT({
    id: jwtContent.id,
    groupId: jwtContent.groupId,
    projectId: jwtContent.projectId,
    duration: jwtContent.duration,
    refreshToken,
  });

  return { token, refreshToken };
}
