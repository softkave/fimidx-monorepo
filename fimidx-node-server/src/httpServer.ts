import type {Server} from 'node:http';
import express from 'express';
import {addCallbackEndpoint} from './httpEndpoints/cbs/addCallbackEndpoint.js';
import {deleteCallbacksEndpoint} from './httpEndpoints/cbs/deleteCallbacksEndpoint.js';
import {updateCallbackEndpoint} from './httpEndpoints/cbs/updateCallbackEndpoint.js';
import {cleanupDeletedObjsEndpoint} from './httpEndpoints/internalCbs/cleanupDeletedObjsEndpoint.js';
import {indexObjsEndpoint} from './httpEndpoints/internalCbs/indexObjsEndpoint.js';
import {purgeSourceMapCacheEndpoint} from './httpEndpoints/internalCbs/purgeSourceMapCacheEndpoint.js';
import {symbolicateLogsEndpoint} from './httpEndpoints/internalCbs/symbolicateLogsEndpoint.js';
import {unzipSourceMapsEndpoint} from './httpEndpoints/internalCbs/unzipSourceMapsEndpoint.js';
import {errorMiddleware} from './http/errorMiddleware.js';
import {
  createInternalAuthMiddleware,
  kInternalAccessKeyHeader,
} from './http/internalAuthMiddleware.js';
import {wrapAsync} from './http/wrapAsync.js';
import {fimidxNodeWinstonLogger} from './utils/fimidxNodeloggers.js';

export {kInternalAccessKeyHeader};

export function startHttpServer(params: {
  port: number;
  internalAccessKey: string;
}): Server {
  const {port, internalAccessKey} = params;
  const app = express();

  fimidxNodeWinstonLogger.info('Starting HTTP server');

  app.use(createInternalAuthMiddleware(internalAccessKey));
  app.use(express.json());

  app.post('/cb/addCallback', wrapAsync(addCallbackEndpoint));
  app.post('/cb/deleteCallbacks', wrapAsync(deleteCallbacksEndpoint));
  app.post('/cb/updateCallback', wrapAsync(updateCallbackEndpoint));

  app.post('/objs/indexObjs', wrapAsync(indexObjsEndpoint));
  app.post('/objs/cleanupDeletedObjs', wrapAsync(cleanupDeletedObjsEndpoint));
  app.post('/objs/unzipSourceMaps', wrapAsync(unzipSourceMapsEndpoint));
  app.post('/objs/symbolicateLogs', wrapAsync(symbolicateLogsEndpoint));
  app.post('/objs/purgeSourceMapCache', wrapAsync(purgeSourceMapCacheEndpoint));

  app.use(errorMiddleware);

  return app.listen(port, () => {
    fimidxNodeWinstonLogger.info('HTTP server is running', {port});
  });
}
