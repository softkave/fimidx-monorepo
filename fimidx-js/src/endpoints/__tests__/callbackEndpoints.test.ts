import {describe, test} from 'vitest';
import {getTestVars} from '../../testUtils/test.js';
import {FimidxEndpoints} from '../fimidxEndpoints.js';

const vars = getTestVars();
const endpoints = new FimidxEndpoints({
  authToken: vars.authToken,
  serverURL: vars.serverURL,
});

describe('callback endpoints', () => {
  test('add, list, executions, update, delete callback', async () => {
    const name = `sdk-callback-${Date.now()}`;
    const timeout = new Date(Date.now() + 60 * 60_000).toISOString();

    const {callback} = await endpoints.callbacks.addCallback({
      projectId: vars.projectId,
      name,
      url: 'https://example.com/sdk-hook',
      method: 'POST',
      timeout,
      requestBody: '{"from":"sdk"}',
    });

    await endpoints.callbacks.getCallbacks({
      query: {
        projectId: vars.projectId,
        id: {eq: callback.id},
      },
      limit: 1,
    });

    await endpoints.callbacks.getCallbackExecutions({
      callbackId: callback.id,
      page: 1,
      limit: 10,
    });

    await endpoints.callbacks.updateCallbacks({
      query: {
        projectId: vars.projectId,
        id: {eq: callback.id},
      },
      update: {
        name: `${name}-updated`,
      },
    });

    await endpoints.callbacks.deleteCallbacks({
      query: {
        projectId: vars.projectId,
        id: {eq: callback.id},
      },
    });
  });
});
