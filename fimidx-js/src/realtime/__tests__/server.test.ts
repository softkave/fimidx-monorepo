import {createPublicKey, generateKeyPairSync, verify} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {
  createRealtimeTokenRoute,
  generateRealtimeKeyPair,
  getRealtimePublicKey,
  mintRealtimeToken,
  RealtimeTokenError,
} from '../server/index.js';

function verifyToken(token: string, publicKey: string) {
  const [header, payload, signature] = token.split('.');
  const key = createPublicKey({
    key: {kty: 'OKP', crv: 'Ed25519', x: publicKey},
    format: 'jwk',
  });
  const valid = verify(
    null,
    Buffer.from(`${header}.${payload}`),
    key,
    Buffer.from(signature, 'base64url'),
  );
  return {
    valid,
    header: JSON.parse(Buffer.from(header, 'base64url').toString()),
    claims: JSON.parse(Buffer.from(payload, 'base64url').toString()),
  };
}

const grants = [{room: 'post:1', ops: ['subscribe' as const]}];

describe('realtime token minting', () => {
  it('signs EdDSA tokens verifiable with the registered public key', () => {
    const pair = generateRealtimeKeyPair();
    expect(pair.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(getRealtimePublicKey(pair.privateKey)).toBe(pair.publicKey);

    const minted = mintRealtimeToken(
      {privateKey: pair.privateKey, kid: 'rk_1', projectId: 'p1'},
      {sub: 'u1', grants, info: {name: 'Ada'}, iat: 1_000, ttlSec: 300},
    );
    const {valid, header, claims} = verifyToken(minted.token, pair.publicKey);
    expect(valid).toBe(true);
    expect(header).toEqual({alg: 'EdDSA', kid: 'rk_1', typ: 'JWT'});
    expect(claims).toMatchObject({
      iss: 'fimidx:project:p1',
      aud: 'fimidx-realtime',
      sub: 'u1',
      pid: 'p1',
      iat: 1_000,
      exp: 1_300,
      grants,
      info: {name: 'Ada'},
    });
    expect(claims.jti).toBeTruthy();
    expect(minted.expiresAt).toBe(1_300_000);
  });

  it('accepts PEM and KeyObject private keys', () => {
    const {privateKey, publicKey} = generateKeyPairSync('ed25519');
    const x = publicKey.export({format: 'jwk'}).x as string;
    const pem = privateKey.export({format: 'pem', type: 'pkcs8'}) as string;
    for (const key of [pem, privateKey]) {
      const {token} = mintRealtimeToken(
        {privateKey: key, kid: 'k', projectId: 'p'},
        {sub: 'u', grants},
      );
      expect(verifyToken(token, x).valid).toBe(true);
    }
  });

  it('rejects bad keys and claims the server would refuse', () => {
    const {privateKey} = generateRealtimeKeyPair();
    const key = {privateKey, kid: 'k', projectId: 'p'};
    const rsa = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey;

    for (const bad of ['short', rsa]) {
      expect(() =>
        mintRealtimeToken({...key, privateKey: bad}, {sub: 'u', grants}),
      ).toThrow(RealtimeTokenError);
    }
    const invalid = [
      {sub: 'u', grants, ttlSec: 901},
      {sub: 'u', grants, ttlSec: 0},
      {sub: '', grants},
      {sub: 'u', grants: [{room: 'post:**', ops: ['subscribe' as const]}]},
      {sub: 'u', grants: [{room: 'post:1', ops: []}]},
      {sub: 'u', grants: [{room: 'post:1', ops: ['admin' as 'subscribe']}]},
      {
        sub: 'u',
        grants: Array.from({length: 51}, (_, i) => ({
          room: `r:${i}`,
          ops: ['subscribe' as const],
        })),
      },
    ];
    for (const claims of invalid) {
      expect(() => mintRealtimeToken(key, claims)).toThrow(RealtimeTokenError);
    }
  });
});

describe('createRealtimeTokenRoute', () => {
  const pair = generateRealtimeKeyPair();
  const key = {privateKey: pair.privateKey, kid: 'rk_1', projectId: 'p1'};
  const post = (body?: unknown) =>
    new Request('https://app.test/api/realtime-token', {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('mints for authorized users and passes the request body through', async () => {
    const route = createRealtimeTokenRoute({
      key,
      ttlSec: 120,
      authorize: (_request, body) => {
        const {postId} = body as {postId: string};
        return {
          sub: 'u1',
          grants: [{room: `post:${postId}`, ops: ['subscribe']}],
        };
      },
    });
    const res = await route(post({postId: '42'}));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const {token, expiresAt} = (await res.json()) as {
      token: string;
      expiresAt: number;
    };
    const {valid, claims} = verifyToken(token, pair.publicKey);
    expect(valid).toBe(true);
    expect(claims.grants).toEqual([{room: 'post:42', ops: ['subscribe']}]);
    expect(claims.exp - claims.iat).toBe(120);
    expect(expiresAt).toBe(claims.exp * 1000);
  });

  it('denies, passes through responses and hides failures', async () => {
    const errors: unknown[] = [];
    const denied = createRealtimeTokenRoute({key, authorize: () => null});
    expect((await denied(post())).status).toBe(403);

    const signedOut = createRealtimeTokenRoute({
      key,
      authorize: () => new Response('sign in', {status: 401}),
    });
    expect((await signedOut(post())).status).toBe(401);

    const broken = createRealtimeTokenRoute({
      key,
      onError: error => errors.push(error),
      authorize: () => {
        throw new Error('db down: secret detail');
      },
    });
    const res = await broken(post());
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
    expect(errors).toHaveLength(1);

    const route = createRealtimeTokenRoute({key, authorize: () => null});
    expect(
      (await route(new Request('https://app.test', {method: 'GET'}))).status,
    ).toBe(405);
    const badJson = new Request('https://app.test', {
      method: 'POST',
      body: '{',
    });
    expect((await route(badJson)).status).toBe(400);
  });

  it('fails at startup with an invalid key', () => {
    expect(() =>
      createRealtimeTokenRoute({
        key: {...key, privateKey: 'nope'},
        authorize: () => null,
      }),
    ).toThrow(RealtimeTokenError);
  });
});
