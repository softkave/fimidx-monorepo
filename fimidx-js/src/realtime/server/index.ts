import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import {
  defaultRealtimeIssuer,
  kRealtimeAudience,
  kRealtimeGrantOps,
  kRealtimeRoomPatternRegex,
  kRealtimeTokenLimits,
  type RealtimeGrant,
  type RealtimeTokenClaims,
  type RealtimeTokenInfo,
} from '../protocol.js';

/**
 * Server-only: signs connection tokens with the app's Ed25519 private key.
 * fimidx stores only the public key, so minting needs no network call.
 */

export class RealtimeTokenError extends Error {
  override name = 'RealtimeTokenError';
}

/**
 * A private key as a base64url 32-byte Ed25519 seed (what
 * `generateRealtimeKeyPair` returns), a PKCS#8 PEM string or a KeyObject.
 */
export type RealtimePrivateKeyInput = string | KeyObject;

/** PKCS#8 DER prefix for a raw Ed25519 seed (RFC 8410). */
const kEd25519Pkcs8Prefix = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);

export function parseRealtimePrivateKey(
  key: RealtimePrivateKeyInput,
): KeyObject {
  let parsed: KeyObject;
  try {
    if (typeof key !== 'string') {
      parsed = key;
    } else if (key.includes('-----BEGIN')) {
      parsed = createPrivateKey(key);
    } else {
      const seed = Buffer.from(key.trim(), 'base64url');
      if (seed.length !== 32) {
        throw new RealtimeTokenError('Expected a 32-byte base64url seed');
      }
      parsed = createPrivateKey({
        key: Buffer.concat([kEd25519Pkcs8Prefix, seed]),
        format: 'der',
        type: 'pkcs8',
      });
    }
  } catch (error) {
    if (error instanceof RealtimeTokenError) throw error;
    throw new RealtimeTokenError('Invalid realtime private key');
  }

  if (parsed.type !== 'private' || parsed.asymmetricKeyType !== 'ed25519') {
    throw new RealtimeTokenError('Realtime private keys must be Ed25519');
  }
  return parsed;
}

/** The base64url public key to register in fimidx for a private key. */
export function getRealtimePublicKey(key: RealtimePrivateKeyInput) {
  const jwk = createPublicKey(parseRealtimePrivateKey(key)).export({
    format: 'jwk',
  });
  return jwk.x as string;
}

/**
 * Creates a signing key pair. Register `publicKey` in fimidx; keep
 * `privateKey` in the app backend's secrets.
 */
export function generateRealtimeKeyPair() {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const privateJwk = privateKey.export({format: 'jwk'});
  const publicJwk = publicKey.export({format: 'jwk'});
  return {
    publicKey: publicJwk.x as string,
    privateKey: privateJwk.d as string,
  };
}

export interface RealtimeSigningKey {
  privateKey: RealtimePrivateKeyInput;
  /** The `kid` fimidx assigned when the public key was registered. */
  kid: string;
  projectId: string;
  /** Defaults to `fimidx:project:<projectId>`. Must match the key's issuer. */
  issuer?: string;
}

export interface MintRealtimeTokenClaims {
  /** The app's stable user ID. */
  sub: string;
  grants: RealtimeGrant[];
  info?: RealtimeTokenInfo;
  /** Opaque; passed to webhooks. */
  meta?: Record<string, unknown>;
  /** Defaults to 10 minutes; at most 15. */
  ttlSec?: number;
  jti?: string;
  /** Seconds since the epoch; defaults to now. */
  iat?: number;
}

export interface MintedRealtimeToken {
  token: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  claims: RealtimeTokenClaims;
}

const kDefaultTtlSec = 10 * 60;
const kGrantOps = new Set<string>(Object.values(kRealtimeGrantOps));

function assertValidClaims(claims: MintRealtimeTokenClaims, ttlSec: number) {
  if (
    !Number.isInteger(ttlSec) ||
    ttlSec < 1 ||
    ttlSec > kRealtimeTokenLimits.maxTokenLifetimeSec
  ) {
    throw new RealtimeTokenError(
      `ttlSec must be 1-${kRealtimeTokenLimits.maxTokenLifetimeSec} seconds`,
    );
  }
  if (!claims.sub || claims.sub.length > kRealtimeTokenLimits.maxSubLength) {
    throw new RealtimeTokenError('sub is required (at most 200 characters)');
  }
  if (claims.grants.length > kRealtimeTokenLimits.maxGrants) {
    throw new RealtimeTokenError(
      `At most ${kRealtimeTokenLimits.maxGrants} grants per token`,
    );
  }
  for (const grant of claims.grants) {
    const segments = grant.room.split(':').length;
    if (
      grant.room.length > kRealtimeTokenLimits.maxRoomNameLength ||
      segments > kRealtimeTokenLimits.maxRoomSegments ||
      !kRealtimeRoomPatternRegex.test(grant.room)
    ) {
      throw new RealtimeTokenError(
        `Invalid grant room pattern "${grant.room}"`,
      );
    }
    if (
      !grant.ops.length ||
      grant.ops.length > kGrantOps.size ||
      grant.ops.some(op => !kGrantOps.has(op))
    ) {
      throw new RealtimeTokenError(`Invalid grant ops for "${grant.room}"`);
    }
  }
}

function base64urlJson(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Signs a connection token locally. */
export function mintRealtimeToken(
  key: RealtimeSigningKey,
  claims: MintRealtimeTokenClaims,
): MintedRealtimeToken {
  const ttlSec = claims.ttlSec ?? kDefaultTtlSec;
  assertValidClaims(claims, ttlSec);
  const privateKey = parseRealtimePrivateKey(key.privateKey);
  const iat = claims.iat ?? Math.floor(Date.now() / 1000);
  const payload: RealtimeTokenClaims = {
    iss: key.issuer ?? defaultRealtimeIssuer(key.projectId),
    aud: kRealtimeAudience,
    sub: claims.sub,
    pid: key.projectId,
    iat,
    exp: iat + ttlSec,
    jti: claims.jti ?? uuidv7(),
    grants: claims.grants,
    ...(claims.info ? {info: claims.info} : {}),
    ...(claims.meta ? {meta: claims.meta} : {}),
  };
  const header = {alg: 'EdDSA', kid: key.kid, typ: 'JWT'};
  const signingInput = `${base64urlJson(header)}.${base64urlJson(payload)}`;
  const signature = sign(null, Buffer.from(signingInput), privateKey);
  return {
    token: `${signingInput}.${signature.toString('base64url')}`,
    expiresAt: payload.exp * 1000,
    claims: payload,
  };
}

export type RealtimeAuthorizeResult = Omit<MintRealtimeTokenClaims, 'iat'>;

export interface CreateRealtimeTokenRouteOptions {
  key: RealtimeSigningKey;
  /**
   * The app's own access check, e.g. "can this user edit post X?". Return
   * the user's ID and grants, `null` to deny, or a Response to send as-is
   * (for example a 401 when signed out).
   */
  authorize: (
    request: Request,
    body: unknown,
  ) =>
    | Promise<RealtimeAuthorizeResult | null | Response>
    | RealtimeAuthorizeResult
    | null
    | Response;
  /** Default token lifetime when `authorize` doesn't set one. */
  ttlSec?: number;
  onError?: (error: unknown) => void;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * A fetch-style POST handler (Next.js App Router: `export const POST =
 * createRealtimeTokenRoute(...)`). The request body, if JSON, is passed to
 * `authorize`, so clients can say which rooms they want. Responds with
 * `{token, expiresAt}`.
 */
export function createRealtimeTokenRoute(
  options: CreateRealtimeTokenRouteOptions,
) {
  // Fail at startup rather than on the first request.
  parseRealtimePrivateKey(options.key.privateKey);

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') {
      return json(405, {error: 'method_not_allowed'});
    }

    let body: unknown = undefined;
    const text = await request.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return json(400, {error: 'invalid_json'});
      }
    }

    try {
      const result = await options.authorize(request, body);
      if (result instanceof Response) return result;
      if (!result) return json(403, {error: 'forbidden'});

      const minted = mintRealtimeToken(options.key, {
        ...result,
        ttlSec: result.ttlSec ?? options.ttlSec,
      });
      return json(200, {token: minted.token, expiresAt: minted.expiresAt});
    } catch (error) {
      options.onError?.(error);
      return json(500, {error: 'token_unavailable'});
    }
  };
}

export * from './keys.js';
