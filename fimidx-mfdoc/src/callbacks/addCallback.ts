import {
  AddCallbackEndpointArgs,
  IAddCallbackEndpointResponse,
} from 'fimidx-core/definitions/callback';
import {mfdocConstruct, MfdocHttpEndpointMethod} from 'mfdoc';
import {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {kProjectId} from '../utils.js';

export const addCallbackSchema = mfdocConstruct.constructHttpEndpointDefinition<
  AnyObject,
  AnyObject,
  AnyObject,
  AddCallbackEndpointArgs,
  AnyObject,
  IAddCallbackEndpointResponse,
  AddCallbackEndpointArgs
>({
  method: MfdocHttpEndpointMethod.Post,
  name: 'fimidx/callbacks/addCallback',
  description: 'Add a scheduled HTTP callback.',
  tags: [kTags.public],
  path: '/callbacks',
  requestBody: mfdocConstruct.constructObject<AddCallbackEndpointArgs>({
    name: 'AddCallbackArgs',
    description: 'Arguments for adding a callback.',
    fields: {
      projectId: mfdocConstruct.constructObjectField({
        required: true,
        data: kProjectId,
      }),
      url: mfdocConstruct.constructObjectField({
        required: true,
        data: mfdocConstruct.constructString({
          description: 'Callback URL.',
        }),
      }),
      method: mfdocConstruct.constructObjectField({
        required: true,
        data: mfdocConstruct.constructString({
          description: 'HTTP method.',
        }),
      }),
      name: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructString({
          description: 'Callback name.',
        }),
      }),
      description: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructString({
          description: 'Callback description.',
        }),
      }),
      requestHeaders: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructObject({
          name: 'CallbackRequestHeaders',
        }),
      }),
      requestBody: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructString({
          description: 'Request body.',
        }),
      }),
      timeout: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructString({
          description: 'ISO datetime for one-shot execution.',
        }),
      }),
      requestTimeoutMs: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructNumber({
          description: 'Maximum outbound request duration in milliseconds.',
        }),
      }),
      intervalFrom: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructString({
          description: 'ISO datetime when interval starts.',
        }),
      }),
      intervalMs: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructNumber({
          description: 'Interval between executions in ms.',
        }),
      }),
      idempotencyKey: mfdocConstruct.constructObjectField({
        required: false,
        data: mfdocConstruct.constructString({
          description: 'Idempotency key.',
        }),
      }),
    },
  }),
  responseBody: mfdocConstruct.constructObject<IAddCallbackEndpointResponse>({
    name: 'AddCallbackResult',
    description: 'Created callback.',
    fields: {
      callback: mfdocConstruct.constructObjectField({
        required: true,
        data: mfdocConstruct.constructObject({
          name: 'Callback',
        }),
      }),
    },
  }),
});
