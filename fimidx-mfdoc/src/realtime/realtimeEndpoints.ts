import {
  mfdocConstruct,
  type MfdocHttpEndpointDefinitionTypePrimitive,
  MfdocHttpEndpointMethod,
} from 'mfdoc';
import type {AnyObject} from 'softkave-js-utils';
import {kTags} from '../tags.js';
import {
  boolean,
  kRealtimeKey,
  kRealtimeKeyStatus,
  kRealtimeProjectId,
  kRealtimeRoom,
  kRealtimeRoomPattern,
  kRealtimeRule,
  kRealtimeRuleSettingsInput,
  number,
  string,
  stringArray,
} from './realtimeTypes.js';

const field = mfdocConstruct.constructObjectField;
const object = (params: Parameters<typeof mfdocConstruct.constructObject>[0]) =>
  mfdocConstruct.constructObject<AnyObject>(params as never);
const projectIdField = field({required: true, data: kRealtimeProjectId});

function endpoint(params: {
  name: string;
  description: string;
  path: string;
  method?: MfdocHttpEndpointMethod;
  requestBody: ReturnType<typeof object>;
  responseBody?: ReturnType<typeof object>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}): MfdocHttpEndpointDefinitionTypePrimitive<
  any,
  any,
  any,
  any,
  any,
  any,
  any
> {
  return mfdocConstruct.constructHttpEndpointDefinition({
    method: params.method ?? MfdocHttpEndpointMethod.Post,
    name: `fimidx/realtime/${params.name}`,
    description: params.description,
    tags: [kTags.public],
    path: params.path,
    requestBody: params.requestBody,
    responseBody: params.responseBody,
  });
}

const keyResult = object({
  name: 'RealtimeKeyResult',
  fields: {key: field({required: true, data: kRealtimeKey})},
});
const ruleResult = object({
  name: 'RealtimeRuleResult',
  fields: {rule: field({required: true, data: kRealtimeRule})},
});
const origins = field({
  required: false,
  data: stringArray('Origins like https://app.example.com (no path).'),
});

export const addRealtimeKeySchema = endpoint({
  name: 'addRealtimeKey',
  description:
    'Register a public key for verifying realtime tokens. Requires `realtime:configure`.',
  path: '/realtime/keys',
  requestBody: object({
    name: 'AddRealtimeKeyArgs',
    fields: {
      projectId: projectIdField,
      name: field({required: true, data: string()}),
      publicKey: field({
        required: true,
        data: string('Raw Ed25519 public key, base64url (JWK `x`).'),
      }),
      issuer: field({
        required: false,
        data: string('Defaults to `fimidx:project:<projectId>`.'),
      }),
      allowedOrigins: origins,
      allowNoOrigin: field({required: false, data: boolean()}),
    },
  }),
  responseBody: keyResult,
});

export const getRealtimeKeysSchema = endpoint({
  name: 'getRealtimeKeys',
  description: "List a project's realtime keys. Requires `realtime:configure`.",
  path: '/realtime/keys/fetch',
  requestBody: object({
    name: 'GetRealtimeKeysArgs',
    fields: {projectId: projectIdField},
  }),
  responseBody: object({
    name: 'GetRealtimeKeysResult',
    fields: {
      keys: field({
        required: true,
        data: mfdocConstruct.constructArray({type: kRealtimeKey}),
      }),
    },
  }),
});

export const updateRealtimeKeySchema = endpoint({
  name: 'updateRealtimeKey',
  description:
    'Rename, disable or change origins for a key. Requires `realtime:configure`.',
  path: '/realtime/keys/update',
  requestBody: object({
    name: 'UpdateRealtimeKeyArgs',
    fields: {
      projectId: projectIdField,
      keyId: field({required: true, data: string()}),
      update: field({
        required: true,
        data: object({
          name: 'UpdateRealtimeKeyFields',
          fields: {
            name: field({required: false, data: string()}),
            status: field({required: false, data: kRealtimeKeyStatus}),
            allowedOrigins: origins,
            allowNoOrigin: field({required: false, data: boolean()}),
          },
        }),
      }),
    },
  }),
  responseBody: keyResult,
});

export const deleteRealtimeKeySchema = endpoint({
  name: 'deleteRealtimeKey',
  description: 'Delete a key. Requires `realtime:configure`.',
  path: '/realtime/keys',
  method: MfdocHttpEndpointMethod.Delete,
  requestBody: object({
    name: 'DeleteRealtimeKeyArgs',
    fields: {
      projectId: projectIdField,
      keyId: field({required: true, data: string()}),
    },
  }),
});

export const addRealtimeRuleSchema = endpoint({
  name: 'addRealtimeRule',
  description:
    'Add settings for rooms matching a pattern. Requires `realtime:configure`.',
  path: '/realtime/rules',
  requestBody: object({
    name: 'AddRealtimeRuleArgs',
    fields: {
      projectId: projectIdField,
      pattern: field({required: true, data: kRealtimeRoomPattern}),
      ...kRealtimeRuleSettingsInput,
    },
  }),
  responseBody: ruleResult,
});

export const getRealtimeRulesSchema = endpoint({
  name: 'getRealtimeRules',
  description: "List a project's room rules. Requires `realtime:configure`.",
  path: '/realtime/rules/fetch',
  requestBody: object({
    name: 'GetRealtimeRulesArgs',
    fields: {projectId: projectIdField},
  }),
  responseBody: object({
    name: 'GetRealtimeRulesResult',
    fields: {
      rules: field({
        required: true,
        data: mfdocConstruct.constructArray({type: kRealtimeRule}),
      }),
    },
  }),
});

export const updateRealtimeRuleSchema = endpoint({
  name: 'updateRealtimeRule',
  description: 'Update a room rule. Requires `realtime:configure`.',
  path: '/realtime/rules/update',
  requestBody: object({
    name: 'UpdateRealtimeRuleArgs',
    fields: {
      projectId: projectIdField,
      ruleId: field({required: true, data: string()}),
      update: field({
        required: true,
        data: object({
          name: 'UpdateRealtimeRuleFields',
          fields: {
            pattern: field({required: false, data: kRealtimeRoomPattern}),
            ...kRealtimeRuleSettingsInput,
            rotateWebhookSecret: field({
              required: false,
              data: mfdocConstruct.constructBoolean({
                description:
                  'Issue a new webhook signing secret, returned once in the response.',
              }),
            }),
          },
        }),
      }),
    },
  }),
  responseBody: ruleResult,
});

export const deleteRealtimeRuleSchema = endpoint({
  name: 'deleteRealtimeRule',
  description: 'Delete a room rule. Requires `realtime:configure`.',
  path: '/realtime/rules',
  method: MfdocHttpEndpointMethod.Delete,
  requestBody: object({
    name: 'DeleteRealtimeRuleArgs',
    fields: {
      projectId: projectIdField,
      ruleId: field({required: true, data: string()}),
    },
  }),
});

const serverMessage = object({
  name: 'RealtimeServerMessage',
  description: 'Set exactly one of `room` or `toUsers`.',
  fields: {
    room: field({required: false, data: kRealtimeRoom}),
    toUsers: field({
      required: false,
      data: stringArray('Deliver to each `user:<sub>` room instead (max 100).'),
    }),
    event: field({
      required: true,
      data: string(
        'Event name, [A-Za-z0-9_.:-]. `server.` and `fimidx.` are allowed here.',
      ),
    }),
    data: field({
      required: false,
      data: mfdocConstruct.constructBase({}),
    }),
    id: field({
      required: false,
      data: string('Stable ID; retries return the first result.'),
    }),
    excludeConnectionId: field({
      required: false,
      data: string('This connection gets a `cursor` instead of the message.'),
    }),
    ephemeral: field({
      required: false,
      data: boolean('Not sequenced or stored.'),
    }),
  },
});

const publishError = object({
  name: 'RealtimePublishError',
  fields: {
    code: field({required: true, data: string()}),
    message: field({required: true, data: string()}),
    retryable: field({required: true, data: boolean()}),
  },
});

const publishResult = object({
  name: 'RealtimePublishResult',
  description:
    '`published`/`duplicate` carry `epoch` and `seq`; `error` carries `error`.',
  fields: {
    room: field({required: true, data: kRealtimeRoom}),
    status: field({
      required: true,
      data: mfdocConstruct.constructString({
        valid: ['published', 'duplicate', 'ephemeral', 'error'],
        enumName: 'RealtimePublishStatus',
      }),
    }),
    epoch: field({required: false, data: string()}),
    seq: field({required: false, data: string()}),
    error: field({required: false, data: publishError}),
  },
});

export const publishRealtimeSchema = endpoint({
  name: 'publish',
  description:
    'Publish up to 100 messages from your backend. Rooms need a matching rule. Requires `realtime:publish`.',
  path: '/realtime/publish',
  requestBody: object({
    name: 'PublishRealtimeArgs',
    fields: {
      projectId: projectIdField,
      messages: field({
        required: true,
        data: mfdocConstruct.constructArray({type: serverMessage}),
      }),
    },
  }),
  responseBody: object({
    name: 'PublishRealtimeResult',
    fields: {
      results: field({
        required: true,
        data: mfdocConstruct.constructArray({
          type: publishResult,
          description: 'One per target room, in request order.',
        }),
      }),
    },
  }),
});

export const getRealtimeRoomsSchema = endpoint({
  name: 'getRooms',
  description:
    'List rooms with connected members and their counts. Requires `realtime:read`.',
  path: '/realtime/rooms/fetch',
  requestBody: object({
    name: 'GetRealtimeRoomsArgs',
    fields: {
      projectId: projectIdField,
      pattern: field({required: false, data: kRealtimeRoomPattern}),
      cursor: field({
        required: false,
        data: string('From the previous page.'),
      }),
      limit: field({required: false, data: number('1 to 500, default 100.')}),
    },
  }),
  responseBody: object({
    name: 'GetRealtimeRoomsResult',
    fields: {
      rooms: field({
        required: true,
        data: mfdocConstruct.constructArray({
          type: object({
            name: 'RealtimeActiveRoom',
            fields: {
              room: field({required: true, data: kRealtimeRoom}),
              connections: field({required: true, data: number()}),
            },
          }),
        }),
      }),
      cursor: field({
        required: true,
        data: mfdocConstruct.constructOrCombination({
          types: [string(), mfdocConstruct.constructNull({})],
        }),
      }),
    },
  }),
});

export const kickRealtimeSchema = endpoint({
  name: 'kick',
  description:
    'Disconnect current connections matching every filter (at least one). With `room` or `roomPattern` they only leave those rooms. Does not stop reconnects; use `revoke` for that. Requires `realtime:kick`.',
  path: '/realtime/kick',
  requestBody: object({
    name: 'KickRealtimeArgs',
    fields: {
      projectId: projectIdField,
      room: field({required: false, data: kRealtimeRoom}),
      roomPattern: field({required: false, data: kRealtimeRoomPattern}),
      sub: field({required: false, data: string('Token subject.')}),
      connectionId: field({required: false, data: string()}),
      jti: field({required: false, data: string('Token ID.')}),
      code: field({
        required: false,
        data: number('App close code, 4500 to 4999 (default 4500).'),
      }),
      reason: field({
        required: false,
        data: string('Up to 120 characters (default "kicked").'),
      }),
    },
  }),
});

export const revokeRealtimeSchema = endpoint({
  name: 'revoke',
  description:
    'Deny a token (`jti`) or every current token of a user (`sub`), optionally only for matching rooms, and disconnect them. Requires `realtime:kick`.',
  path: '/realtime/revoke',
  requestBody: object({
    name: 'RevokeRealtimeArgs',
    fields: {
      projectId: projectIdField,
      jti: field({required: false, data: string()}),
      sub: field({required: false, data: string()}),
      roomPattern: field({required: false, data: kRealtimeRoomPattern}),
    },
  }),
});

const tokenInfo = object({
  name: 'RealtimeMemberInfo',
  description: 'Display info the token carried.',
  fields: {
    name: field({required: false, data: string()}),
    color: field({required: false, data: string()}),
    avatar: field({required: false, data: string()}),
  },
});

const presenceMember = object({
  name: 'RealtimePresenceMember',
  fields: {
    sub: field({required: true, data: string('Token subject.')}),
    connectionIds: field({
      required: true,
      data: stringArray("All of this user's connections in the room."),
    }),
    info: field({required: false, data: tokenInfo}),
    state: field({
      required: false,
      data: mfdocConstruct.constructBase({}),
    }),
  },
});

export const getRealtimePresenceSchema = endpoint({
  name: 'getPresence',
  description:
    'List the current members of a room, one per user. The room needs a matching rule with `presence` enabled and not `broadcastOnly`. Requires `realtime:read`.',
  path: '/realtime/rooms/presence',
  requestBody: object({
    name: 'GetRealtimePresenceArgs',
    fields: {
      projectId: projectIdField,
      room: field({required: true, data: kRealtimeRoom}),
    },
  }),
  responseBody: object({
    name: 'GetRealtimePresenceResult',
    fields: {
      members: field({
        required: true,
        data: mfdocConstruct.constructArray({type: presenceMember}),
      }),
    },
  }),
});

const historySender = object({
  name: 'RealtimeHistorySender',
  description: 'A user connection, or `server: true` for backend publishes.',
  fields: {
    sub: field({required: false, data: string()}),
    connectionId: field({required: false, data: string()}),
    info: field({required: false, data: tokenInfo}),
    server: field({required: false, data: boolean()}),
  },
});

const historyItem = object({
  name: 'RealtimeHistoryItem',
  fields: {
    seq: field({required: true, data: string('Room sequence number.')}),
    event: field({required: true, data: string()}),
    data: field({required: false, data: mfdocConstruct.constructBase({})}),
    from: field({required: true, data: historySender}),
    at: field({required: true, data: number('Unix time in milliseconds.')}),
  },
});

export const getRealtimeHistorySchema = endpoint({
  name: 'getHistory',
  description:
    "Read retained events of a room, oldest first. Page back with `before` set to the first item's `seq` while `hasMore`. `gap` means events are missing, so don't treat the range as contiguous. The room needs a matching rule with `history`. Requires `realtime:read`.",
  path: '/realtime/rooms/history',
  requestBody: object({
    name: 'GetRealtimeHistoryArgs',
    fields: {
      projectId: projectIdField,
      room: field({required: true, data: kRealtimeRoom}),
      before: field({
        required: false,
        data: string('Only events older than this `seq`. Default: the latest.'),
      }),
      limit: field({
        required: false,
        data: number('1 to 500 (default 50), also capped by the rule.'),
      }),
    },
  }),
  responseBody: object({
    name: 'GetRealtimeHistoryResult',
    fields: {
      items: field({
        required: true,
        data: mfdocConstruct.constructArray({type: historyItem}),
      }),
      hasMore: field({
        required: true,
        data: boolean('Older retained events exist before the first item.'),
      }),
      gap: field({
        required: true,
        data: boolean('Events are missing inside the range or at the head.'),
      }),
      epoch: field({
        required: true,
        data: mfdocConstruct.constructOrCombination({
          types: [string(), mfdocConstruct.constructNull({})],
        }),
      }),
      headSeq: field({
        required: true,
        data: mfdocConstruct.constructOrCombination({
          types: [string(), mfdocConstruct.constructNull({})],
        }),
      }),
    },
  }),
});

export const deleteRealtimeSubjectEventsSchema = endpoint({
  name: 'deleteSubjectEvents',
  description:
    'Erase every retained event a user (`sub`) published in the project, e.g. for a deletion request. Rooms stay and later events are unaffected. Recorded in the audit log. Requires `realtime:configure`.',
  path: '/realtime/subjects/delete-events',
  requestBody: object({
    name: 'DeleteRealtimeSubjectEventsArgs',
    fields: {
      projectId: projectIdField,
      sub: field({required: true, data: string('Token subject.')}),
    },
  }),
  responseBody: object({
    name: 'DeleteRealtimeSubjectEventsResult',
    fields: {
      deleted: field({
        required: true,
        data: number('How many retained events were removed.'),
      }),
    },
  }),
});

const usageDay = object({
  name: 'RealtimeUsageDay',
  description: 'Totals for one UTC day.',
  fields: {
    day: field({required: true, data: string('UTC date, `YYYY-MM-DD`.')}),
    connectionMs: field({required: true, data: number()}),
    connectionMinutes: field({required: true, data: number()}),
    connections: field({
      required: true,
      data: number('Authenticated connections opened.'),
    }),
    peakConnections: field({
      required: true,
      data: number('Most connections open at once.'),
    }),
    messagesIn: field({required: true, data: number('Frames from clients.')}),
    bytesIn: field({required: true, data: number()}),
    messagesOut: field({required: true, data: number('Frames to clients.')}),
    bytesOut: field({required: true, data: number()}),
    publishes: field({
      required: true,
      data: number('Accepted publishes from clients and your server.'),
    }),
  },
});

const nullableNumber = (description: string) =>
  mfdocConstruct.constructOrCombination({
    types: [number(description), mfdocConstruct.constructNull({})],
  });

const usageQuota = object({
  name: 'RealtimeQuota',
  description:
    'Limits your operator set for this project. `null` means the platform default applies.',
  fields: {
    maxConnections: field({
      required: true,
      data: nullableNumber('Concurrent connections.'),
    }),
    messagesPerSec: field({
      required: true,
      data: nullableNumber('Project-wide client publishes per second.'),
    }),
    bytesPerSec: field({
      required: true,
      data: nullableNumber('Project-wide inbound payload bytes per second.'),
    }),
    dailyPublishes: field({
      required: true,
      data: nullableNumber('Accepted publishes per UTC day.'),
    }),
    dailyConnectionMinutes: field({
      required: true,
      data: nullableNumber('Connection minutes per UTC day.'),
    }),
  },
});

export const getRealtimeUsageSchema = endpoint({
  name: 'getUsage',
  description:
    'Daily usage totals (UTC days), oldest first; days without usage are left out. Defaults to the last 30 days. Also returns the project\'s operator-set quota. Requires `realtime:read`.',
  path: '/realtime/usage/fetch',
  requestBody: object({
    name: 'GetRealtimeUsageArgs',
    fields: {
      projectId: projectIdField,
      fromDay: field({
        required: false,
        data: string('Inclusive UTC date, `YYYY-MM-DD`.'),
      }),
      toDay: field({
        required: false,
        data: string('Inclusive UTC date, `YYYY-MM-DD`.'),
      }),
    },
  }),
  responseBody: object({
    name: 'GetRealtimeUsageResult',
    fields: {
      days: field({
        required: true,
        data: mfdocConstruct.constructArray({type: usageDay}),
      }),
      quota: field({required: true, data: usageQuota}),
    },
  }),
});
