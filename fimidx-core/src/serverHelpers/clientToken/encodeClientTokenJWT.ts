import { createHash } from "crypto";
import jwt from "jsonwebtoken";
import { v7 as uuidv7 } from "uuid";
import { getJwtConfig } from "../../common/serviceConfig.js";
import type { EncodeClientTokenJWTEndpointArgs } from "../../definitions/clientToken.js";

export const kDefaultExpiresAtDuration = 1000 * 60 * 60 * 24 * 30; // 30 days

export function getJWTSecret() {
  return getJwtConfig().secret;
}

export interface IEncodeClientTokenJWTContent {
  id: string;
  refreshToken?: string;
  /** Token lifetime in milliseconds. Absent for tokens that never expire. */
  duration?: number;
  groupId: string;
  projectId: string;
}

export function makeClientTokenRefreshToken() {
  return createHash("sha256").update(uuidv7()).digest("hex");
}

/**
 * Signs client token JWT content. `duration` is in milliseconds; jsonwebtoken
 * treats a bare number as seconds, so it is always passed as an explicit
 * millisecond string.
 */
export function signClientTokenJWT(content: IEncodeClientTokenJWTContent) {
  const payload: IEncodeClientTokenJWTContent = {
    id: content.id,
    groupId: content.groupId,
    projectId: content.projectId,
    ...(content.refreshToken ? { refreshToken: content.refreshToken } : {}),
    ...(content.duration ? { duration: content.duration } : {}),
  };

  return jwt.sign(
    payload,
    getJWTSecret(),
    content.duration
      ? { expiresIn: `${Math.round(content.duration)}ms` }
      : undefined
  );
}

export async function encodeClientTokenJWT(params: {
  id: string;
  groupId: string;
  projectId: string;
  args: EncodeClientTokenJWTEndpointArgs;
}) {
  const { id, groupId, projectId, args } = params;
  const { refresh, expiresAt: expiresAtDate } = args;

  const refreshToken = refresh ? makeClientTokenRefreshToken() : undefined;

  const expiresAt = expiresAtDate
    ? new Date(expiresAtDate)
    : refreshToken
    ? new Date(Date.now() + kDefaultExpiresAtDuration)
    : undefined;

  const duration = expiresAt ? expiresAt.getTime() - Date.now() : undefined;
  const token = signClientTokenJWT({
    id,
    refreshToken,
    duration,
    groupId,
    projectId,
  });

  return { token, refreshToken };
}
