import {DeleteCallbacksEndpointArgs} from 'fimidx-core/definitions/callback';
import {mfdocConstruct, MfdocHttpEndpointMethod} from 'mfdoc';
import {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {kProjectId} from '../utils.js';

export const deleteCallbacksSchema =
  mfdocConstruct.constructHttpEndpointDefinition<
    AnyObject,
    AnyObject,
    AnyObject,
    DeleteCallbacksEndpointArgs,
    AnyObject,
    AnyObject,
    DeleteCallbacksEndpointArgs
  >({
    method: MfdocHttpEndpointMethod.Delete,
    name: 'fimidx/callbacks/deleteCallbacks',
    description: 'Delete callbacks matching a query.',
    tags: [kTags.public],
    path: '/callbacks',
    requestBody: mfdocConstruct.constructObject<DeleteCallbacksEndpointArgs>({
      name: 'DeleteCallbacksArgs',
      description: 'Arguments for deleting callbacks.',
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
        deleteMany: mfdocConstruct.constructObjectField({
          required: false,
          data: mfdocConstruct.constructBoolean({}),
        }),
      },
    }),
  });
