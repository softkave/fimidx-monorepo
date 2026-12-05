import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({warn: vi.fn()}));

vi.mock('../../utils/fimidxNodeloggers.js', () => ({
  fimidxNodeWinstonLogger: {warn: mocks.warn},
}));

import {createInternalAuthMiddleware} from '../internalAuthMiddleware.js';

function makeRequest(params: {key?: string; requestId?: string} = {}) {
  const headers: Record<string, string | undefined> = {};
  if (params.key) headers['x-internal-access-key'] = params.key;
  if (params.requestId) headers['x-request-id'] = params.requestId;
  return {
    headers,
    method: 'POST',
    path: '/objs/indexObjs',
    get: (name: string) => headers[name.toLowerCase()],
  } as any;
}

function makeResponse() {
  const response = {
    setHeader: vi.fn(),
    status: vi.fn(),
    send: vi.fn(),
  };
  response.status.mockReturnValue(response);
  return response;
}

describe('internal auth request diagnostics', () => {
  beforeEach(() => vi.clearAllMocks());

  it('logs rejected requests without logging the access key', () => {
    const req = makeRequest({key: 'wrong-secret'});
    const res = makeResponse();
    const next = vi.fn();

    createInternalAuthMiddleware('expected-secret')(req, res as any, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.send).toHaveBeenCalledWith('Unauthorized');
    expect(next).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith(
      'x-request-id',
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      )
    );
    expect(mocks.warn).toHaveBeenCalledWith(
      'Rejected internal HTTP request',
      expect.objectContaining({
        method: 'POST',
        path: '/objs/indexObjs',
        status: 401,
        requestId: expect.any(String),
      })
    );
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('wrong-secret');
  });

  it('accepts a valid key and preserves a safe incoming request id', () => {
    const req = makeRequest({key: 'expected-secret', requestId: 'trace-456'});
    const res = makeResponse();
    const next = vi.fn();

    createInternalAuthMiddleware('expected-secret')(req, res as any, next);

    expect(next).toHaveBeenCalledOnce();
    expect(req.headers['x-request-id']).toBe('trace-456');
    expect(res.setHeader).toHaveBeenCalledWith('x-request-id', 'trace-456');
    expect(mocks.warn).not.toHaveBeenCalled();
  });
});
