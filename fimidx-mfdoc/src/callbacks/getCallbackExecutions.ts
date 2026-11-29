import {
  GetCallbackExecutionsEndpointArgs,
  IGetCallbackExecutionsEndpointResponse,
} from 'fimidx-core/definitions/callback';
import {mfdocConstruct, MfdocHttpEndpointMethod} from 'mfdoc';
import {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {kObjectSort} from './callbackTypes.js';

export const getCallbackExecutionsSchema =
  mfdocConstruct.constructHttpEndpointDefinition<
    AnyObject,
    AnyObject,
    AnyObject,
    GetCallbackExecutionsEndpointArgs,
    AnyObject,
    IGetCallbackExecutionsEndpointResponse,
    GetCallbackExecutionsEndpointArgs
  >({
    method: MfdocHttpEndpointMethod.Post,
    name: 'fimidx/callbacks/getCallbackExecutions',
    description: 'List executions for a callback.',
    tags: [kTags.public],
    path: '/callbacks/executions/fetch',
    requestBody:
      mfdocConstruct.constructObject<GetCallbackExecutionsEndpointArgs>({
        name: 'GetCallbackExecutionsArgs',
        description: 'Arguments for listing callback executions.',
        fields: {
          callbackId: mfdocConstruct.constructObjectField({
            required: true,
            data: mfdocConstruct.constructString({
              description: 'Callback ID.',
            }),
          }),
          page: mfdocConstruct.constructObjectField({
            required: false,
            data: mfdocConstruct.constructNumber({}),
          }),
          limit: mfdocConstruct.constructObjectField({
            required: false,
            data: mfdocConstruct.constructNumber({}),
          }),
          sort: mfdocConstruct.constructObjectField({
            required: false,
            data: mfdocConstruct.constructArray({
              type: kObjectSort,
            }),
          }),
        },
      }),
    responseBody:
      mfdocConstruct.constructObject<IGetCallbackExecutionsEndpointResponse>({
        name: 'GetCallbackExecutionsResult',
        description: 'Listed executions.',
        fields: {
          executions: mfdocConstruct.constructObjectField({
            required: true,
            data: mfdocConstruct.constructArray({
              type: mfdocConstruct.constructObject({
                name: 'CallbackExecution',
              }),
            }),
          }),
          page: mfdocConstruct.constructObjectField({
            required: true,
            data: mfdocConstruct.constructNumber({}),
          }),
          limit: mfdocConstruct.constructObjectField({
            required: true,
            data: mfdocConstruct.constructNumber({}),
          }),
          hasMore: mfdocConstruct.constructObjectField({
            required: true,
            data: mfdocConstruct.constructBoolean({}),
          }),
        },
      }),
  });
