import {
  GetCallbacksEndpointArgs,
  IGetCallbacksEndpointResponse,
} from 'fimidx-core/definitions/callback';
import {mfdocConstruct, MfdocHttpEndpointMethod} from 'mfdoc';
import {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {kProjectId} from '../utils.js';

export const getCallbacksSchema =
  mfdocConstruct.constructHttpEndpointDefinition<
    AnyObject,
    AnyObject,
    AnyObject,
    GetCallbacksEndpointArgs,
    AnyObject,
    IGetCallbacksEndpointResponse,
    GetCallbacksEndpointArgs
  >({
    method: MfdocHttpEndpointMethod.Post,
    name: 'fimidx/callbacks/getCallbacks',
    description: 'List callbacks for a project.',
    tags: [kTags.public],
    path: '/callbacks/fetch',
    requestBody: mfdocConstruct.constructObject<GetCallbacksEndpointArgs>({
      name: 'GetCallbacksArgs',
      description: 'Arguments for listing callbacks.',
      fields: {
        query: mfdocConstruct.constructObjectField({
          required: true,
          data: mfdocConstruct.constructObject({
            name: 'CallbacksQuery',
            fields: {
              projectId: mfdocConstruct.constructObjectField({
                required: true,
                data: kProjectId,
              }),
            },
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
      },
    }),
    responseBody: mfdocConstruct.constructObject<IGetCallbacksEndpointResponse>({
      name: 'GetCallbacksResult',
      description: 'Listed callbacks.',
      fields: {
        callbacks: mfdocConstruct.constructObjectField({
          required: true,
          data: mfdocConstruct.constructArray({
            type: mfdocConstruct.constructObject({name: 'Callback'}),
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
