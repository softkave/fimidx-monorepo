import assert from "assert";
import jwt from "jsonwebtoken";
import { OwnServerError } from "../../common/error.js";
import type { IClientToken } from "../../definitions/clientToken.js";
import type { IObjStorage } from "../../storage/types.js";
import {
  getJWTSecret,
  type IEncodeClientTokenJWTContent,
} from "./encodeClientTokenJWT.js";
import { getClientTokenById } from "./getClientTokens.js";

/**
 * Verifies a client token JWT and loads the client token it names. Rejects
 * expired or tampered JWTs, deleted client tokens and scope mismatches with a
 * 401. Every call re-reads the client token, so deletion acts as revocation.
 */
export async function authenticateClientTokenJWT(params: {
  token: string;
  storage?: IObjStorage;
}): Promise<{
  clientToken: IClientToken;
  jwtContent: IEncodeClientTokenJWTContent;
}> {
  const unauthorized = () => new OwnServerError("Unauthorized", 401);
  let jwtContent: IEncodeClientTokenJWTContent;

  try {
    jwtContent = jwt.verify(params.token, getJWTSecret(), {
      algorithms: ["HS256"],
    }) as IEncodeClientTokenJWTContent;
  } catch {
    throw unauthorized();
  }

  assert.ok(
    jwtContent?.id && jwtContent.projectId && jwtContent.groupId,
    unauthorized()
  );

  let clientToken: IClientToken;
  try {
    clientToken = await getClientTokenById({
      id: jwtContent.id,
      projectId: jwtContent.projectId,
      groupId: jwtContent.groupId,
      storage: params.storage,
    });
  } catch (error) {
    if (error instanceof OwnServerError && error.statusCode === 404) {
      throw unauthorized();
    }

    throw error;
  }

  assert.ok(clientToken.projectId === jwtContent.projectId, unauthorized());
  assert.ok(clientToken.groupId === jwtContent.groupId, unauthorized());
  return { clientToken, jwtContent };
}
