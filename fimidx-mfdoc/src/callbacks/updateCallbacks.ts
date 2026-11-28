import {
  IUpdateCallbacksEndpointResponse,
  UpdateCallbacksEndpointArgs,
} from 'fimidx-core/definitions/callback';
import {mfdocConstruct, MfdocHttpEndpointMethod} from 'mfdoc';
import {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {kProjectId} from '../utils.js';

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
          data: mfdocConstruct.constructObject({
            name: 'CallbacksQuery',
            fields: {
              projectId: mfdocConstruct.constructObjectField({
                required: true,
                data: kProjectId,
              }),
              id: mfdocConstruct.constructObjectField({
                required: false,
                data: mfdocConstruct.constructObject({ name: 'StringMetaQuery' }),
              }),
            },
          }),
        }),
        update: mfdocConstruct.constructObjectField({
          required: true,
          data: mfdocConstruct.constructObject({
            name: 'UpdateCallbackFields',
            fields: {
              requestTimeoutMs: mfdocConstruct.constructObjectField({
                required: false,
                data: mfdocConstruct.constructNumber({
                  description: 'Maximum outbound request duration in milliseconds.',
                }),
              }),
              rotateSigningSecret: mfdocConstruct.constructObjectField({
                required: false,
                data: mfdocConstruct.constructBoolean({}),
              }),
            },
          }),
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
        },
      }),
  });
