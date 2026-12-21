import {
  createPublicKey,
  type KeyObject,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
import { LRUCache } from "lru-cache";
import {
  type IRealtimeKey,
  type IRealtimeTokenClaims,
  kRealtimeAudience,
  kRealtimeCloseCodes,
  kRealtimeLimits,
  realtimeTokenClaimsSchema,
} from "../definitions/realtime.js";

export type RealtimeAuthErrorCode =
  | "invalid_token"
  | "token_expired"
  | "forbidden"
  | "unavailable";

/**
 * Authentication failure. `closeCode` is the socket close code to use when the
 * failure ends the connection. Messages are safe to send to clients and never
 * include the token.
 */
export class RealtimeAuthError extends Error {
  readonly name = "RealtimeAuthError";

  constructor(
    readonly code: RealtimeAuthErrorCode,
    message: string,
    readonly closeCode: number = closeCodeFor(code)
  ) {
    super(message);
  }
}

function closeCodeFor(code: RealtimeAuthErrorCode) {
  switch (code) {
    case "token_expired":
      return kRealtimeCloseCodes.tokenExpired;
    case "forbidden":
      return kRealtimeCloseCodes.forbidden;
    case "unavailable":
      return kRealtimeCloseCodes.serviceRestart;
    default:
      return kRealtimeCloseCodes.invalidToken;
  }
}

export interface RealtimeTokenHeader {
  alg: "EdDSA";
  kid: string;
  typ: "JWT";
}

/** Max encoded token size; auth frames are capped at 16 KiB. */
const kMaxTokenLength = 8 * 1024;

function base64urlJson(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** Signs a connection token. Apps normally do this with the SDK helper. */
export function signRealtimeToken(params: {
  privateKey: KeyObject;
  kid: string;
  claims: IRealtimeTokenClaims;
}) {
  const header: RealtimeTokenHeader = { alg: "EdDSA", kid: params.kid, typ: "JWT" };
  const signingInput = `${base64urlJson(header)}.${base64urlJson(params.claims)}`;
  const signature = cryptoSign(
    null,
    Buffer.from(signingInput),
    params.privateKey
  ).toString("base64url");
  return `${signingInput}.${signature}`;
}

function parseJsonPart(part: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) {
    throw new RealtimeAuthError("invalid_token", "Malformed token");
  }

  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new RealtimeAuthError("invalid_token", "Malformed token");
  }
}

/**
 * Splits and shape-checks a token without verifying it. Only used to find the
 * project and key to verify against; callers must not trust the result.
 */
export function decodeRealtimeTokenUnverified(token: unknown) {
  if (typeof token !== "string" || token.length > kMaxTokenLength) {
    throw new RealtimeAuthError("invalid_token", "Malformed token");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || !parts[2] || !/^[A-Za-z0-9_-]+$/.test(parts[2])) {
    throw new RealtimeAuthError("invalid_token", "Malformed token");
  }

  const header = parseJsonPart(parts[0]) as Partial<RealtimeTokenHeader> | null;
  if (
    !header ||
    typeof header !== "object" ||
    header.alg !== "EdDSA" ||
    header.typ !== "JWT" ||
    typeof header.kid !== "string" ||
    header.kid.length === 0 ||
    header.kid.length > 128 ||
    Object.keys(header).some((key) => !["alg", "kid", "typ"].includes(key))
  ) {
    throw new RealtimeAuthError("invalid_token", "Unsupported token header");
  }

  const payload = parseJsonPart(parts[1]) as Record<string, unknown> | null;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new RealtimeAuthError("invalid_token", "Malformed token");
  }

  const pid = payload.pid;
  if (typeof pid !== "string" || pid.length === 0 || pid.length > 200) {
    throw new RealtimeAuthError("invalid_token", "Token has no project");
  }

  return {
    header: header as RealtimeTokenHeader,
    pid,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], "base64url"),
    payload,
  };
}

const publicKeyCache = new LRUCache<string, KeyObject>({ max: 1_000 });

function getPublicKeyObject(publicKey: string) {
  let keyObject = publicKeyCache.get(publicKey);
  if (!keyObject) {
    keyObject = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKey },
      format: "jwk",
    });
    publicKeyCache.set(publicKey, keyObject);
  }

  return keyObject;
}

export interface VerifiedRealtimeToken {
  claims: IRealtimeTokenClaims;
  key: IRealtimeKey;
  /** Expiry in ms since epoch. */
  expiresAt: number;
}

/**
 * Verifies a connection token against the project's active signing key.
 *
 * `getActiveKey` must only return active keys that belong to `projectId` and
 * must throw (not return undefined) if policy can't be loaded, so outages are
 * reported as `unavailable` rather than `invalid_token`.
 */
export async function verifyRealtimeToken(params: {
  token: unknown;
  getActiveKey: (
    projectId: string,
    kid: string
  ) => Promise<IRealtimeKey | undefined>;
  nowMs?: number;
}): Promise<VerifiedRealtimeToken> {
  const decoded = decodeRealtimeTokenUnverified(params.token);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);

  let key: IRealtimeKey | undefined;
  try {
    key = await params.getActiveKey(decoded.pid, decoded.header.kid);
  } catch {
    throw new RealtimeAuthError(
      "unavailable",
      "Authorization policy is unavailable"
    );
  }

  if (
    !key ||
    key.projectId !== decoded.pid ||
    key.kid !== decoded.header.kid ||
    key.status !== "active"
  ) {
    throw new RealtimeAuthError("invalid_token", "Unknown or disabled key");
  }

  const signatureOk = cryptoVerify(
    null,
    Buffer.from(decoded.signingInput),
    getPublicKeyObject(key.publicKey),
    decoded.signature
  );
  if (!signatureOk) {
    throw new RealtimeAuthError("invalid_token", "Invalid token signature");
  }

  const parsed = realtimeTokenClaimsSchema.safeParse(decoded.payload);
  if (!parsed.success) {
    throw new RealtimeAuthError("invalid_token", "Invalid token claims");
  }

  const claims = parsed.data;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(kRealtimeAudience)) {
    throw new RealtimeAuthError("invalid_token", "Invalid token audience");
  }

  if (claims.iss !== key.issuer) {
    throw new RealtimeAuthError("invalid_token", "Invalid token issuer");
  }

  const { clockSkewSec, maxTokenLifetimeSec } = kRealtimeLimits;
  if (claims.exp <= claims.iat) {
    throw new RealtimeAuthError("invalid_token", "Invalid token lifetime");
  }

  if (claims.exp - claims.iat > maxTokenLifetimeSec) {
    throw new RealtimeAuthError(
      "invalid_token",
      `Token lifetime exceeds ${maxTokenLifetimeSec} seconds`
    );
  }

  if (claims.iat > nowSec + clockSkewSec) {
    throw new RealtimeAuthError("invalid_token", "Token issued in the future");
  }

  if (claims.exp + clockSkewSec <= nowSec) {
    throw new RealtimeAuthError("token_expired", "Token expired");
  }

  return { claims, key, expiresAt: claims.exp * 1000 };
}

/**
 * Refresh must keep the project and subject of the connection. Everything
 * else (grants, info, meta) is taken from the new token.
 */
export function assertRefreshKeepsIdentity(
  current: IRealtimeTokenClaims,
  next: IRealtimeTokenClaims
) {
  if (current.pid !== next.pid || current.sub !== next.sub) {
    throw new RealtimeAuthError(
      "forbidden",
      "Refreshed token must keep project and subject"
    );
  }
}
