import {randomUUID} from 'node:crypto';
import type {RequestHandler} from 'express';
import {fimidxNodeWinstonLogger} from '../utils/fimidxNodeloggers.js';

export const kInternalAccessKeyHeader = 'x-internal-access-key';
const kRequestIdHeader = 'x-request-id';
const kSafeRequestIdPattern = /^[a-zA-Z0-9._:-]{1,128}$/;

export function createInternalAuthMiddleware(
  internalAccessKey: string,
): RequestHandler {
  return (req, res, next) => {
    const incomingRequestId = req.get(kRequestIdHeader)?.trim();
    const requestId =
      incomingRequestId && kSafeRequestIdPattern.test(incomingRequestId)
        ? incomingRequestId
        : randomUUID();
    req.headers[kRequestIdHeader] = requestId;
    res.setHeader(kRequestIdHeader, requestId);

    if (req.headers[kInternalAccessKeyHeader] === internalAccessKey) {
      next();
      return;
    }

    fimidxNodeWinstonLogger.warn('Rejected internal HTTP request', {
      requestId,
      method: req.method,
      path: req.path,
      status: 401,
    });
    res.status(401).send('Unauthorized');
  };
}
