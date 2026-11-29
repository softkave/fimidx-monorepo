import {
  IUpdateCallbacksEndpointResponse,
  UpdateCallbacksEndpointArgs,
} from 'fimidx-core/definitions/callback';
import {mfdocConstruct, MfdocHttpEndpointMethod} from 'mfdoc';
import {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {kCallback, kCallbacksQuery, kUpdateCallbackFields} from './callbackTypes.js';

export const updateCallbacksSchema =
  mfdocConstruct.constructHttpEndpointDefinition<
    AnyObject,
    AnyObject,
    AnyObject,
    UpdateCallbacksEndpointArgs,
    AnyObject,
    IUpdateCallbacksEndpointResponse,
    UpdateCallbacksEndpointArgs
  >({
    method: MfdocHttpEndpointMethod.Post,
    name: 'fimidx/callbacks/updateCallbacks',
    description: 'Update a callback.',
    tags: [kTags.public],
    path: '/callbacks/update',
    requestBody: mfdocConstruct.constructObject<UpdateCallbacksEndpointArgs>({
      name: 'UpdateCallbacksArgs',
      description: 'Arguments for updating callbacks.',
      fields: {
        query: mfdocConstruct.constructObjectField({
          required: true,
          data: kCallbacksQuery,
        }),
        update: mfdocConstruct.constructObjectField({
          required: true,
          data: kUpdateCallbackFields,
        }),
      },
    }),
    responseBody:
      mfdocConstruct.constructObject<IUpdateCallbacksEndpointResponse>({
        name: 'UpdateCallbacksResult',
        description: 'Update result.',
        fields: {
          success: mfdocConstruct.constructObjectField({
            required: true,
            data: mfdocConstruct.constructBoolean({}),
          }),
          callback: mfdocConstruct.constructObjectField({
            required: false,
            data: kCallback,
          }),
        },
      }),
  });
