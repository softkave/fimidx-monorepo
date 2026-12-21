import type {
  IRealtimeKey,
  IRealtimeRule,
} from 'fimidx-core/definitions/realtime';
import {mfdocConstruct} from 'mfdoc';
import {kIso8601DateString, kProjectId} from '../utils.js';

const field = mfdocConstruct.constructObjectField;
const string = (description?: string) =>
  mfdocConstruct.constructString({description});
const number = (description?: string) =>
  mfdocConstruct.constructNumber({description});
const boolean = (description?: string) =>
  mfdocConstruct.constructBoolean({description});
const stringArray = (description?: string) =>
  mfdocConstruct.constructArray<string>({type: string(), description});

export const kRealtimeProjectId = kProjectId;

export const kRealtimeRoom = string(
  'Room name, e.g. `doc:123`. Matches `^[\\w:.\\-]{1,200}$`; `$` is reserved.',
);

export const kRealtimeRoomPattern = string(
  'Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.',
);

const kAudit = {
  createdAt: field({required: true, data: kIso8601DateString}),
  updatedAt: field({required: true, data: kIso8601DateString}),
  createdBy: field({required: true, data: string()}),
  createdByType: field({required: true, data: string()}),
  updatedBy: field({required: true, data: string()}),
  updatedByType: field({required: true, data: string()}),
};

export const kRealtimeKeyStatus = mfdocConstruct.constructString({
  valid: ['active', 'disabled'],
  enumName: 'RealtimeKeyStatus',
});

export const kRealtimeKey = mfdocConstruct.constructObject<IRealtimeKey>({
  name: 'RealtimeKey',
  description: 'A public key that verifies realtime tokens for a project.',
  fields: {
    id: field({required: true, data: string()}),
    projectId: field({required: true, data: kProjectId}),
    groupId: field({required: true, data: string()}),
    kid: field({
      required: true,
      data: string('Key ID to put in the token header.'),
    }),
    name: field({required: true, data: string()}),
    publicKey: field({
      required: true,
      data: string('Raw Ed25519 public key, base64url (JWK `x`).'),
    }),
    issuer: field({
      required: true,
      data: string('Expected `iss` claim for tokens signed with this key.'),
    }),
    status: field({required: true, data: kRealtimeKeyStatus}),
    allowedOrigins: field({
      required: true,
      data: stringArray('Browser origins allowed to connect.'),
    }),
    allowNoOrigin: field({
      required: true,
      data: boolean('Allow clients that send no Origin header.'),
    }),
    ...kAudit,
  } as never,
});

export const kRealtimeHistory = mfdocConstruct.constructObject<{
  maxLength: number;
  retentionSec: number;
}>({
  name: 'RealtimeHistorySettings',
  fields: {
    maxLength: field({required: true, data: number('1 to 10,000 messages.')}),
    retentionSec: field({
      required: true,
      data: number('60 seconds to 7 days.'),
    }),
  },
});

/** Rule settings; all optional on input, all present on output. */
function ruleSettingsFields(required: boolean) {
  return {
    clientPublish: field({
      required,
      data: boolean(
        'Clients with a publish grant may publish (default false).',
      ),
    }),
    presence: field({
      required,
      data: boolean('Track presence (default false).'),
    }),
    history: field({
      required,
      data: mfdocConstruct.constructOrCombination({
        types: [kRealtimeHistory, mfdocConstruct.constructNull({})],
      }),
    }),
    maxMembers: field({
      required,
      data: mfdocConstruct.constructOrCombination({
        types: [number(), mfdocConstruct.constructNull({})],
      }),
    }),
    maxPayloadBytes: field({
      required,
      data: number('Largest message payload (default 65536).'),
    }),
    publishRatePerSec: field({
      required,
      data: number('Client publishes per second per connection (default 20).'),
    }),
    webhookEvents: field({
      required,
      data: mfdocConstruct.constructArray<string>({
        type: mfdocConstruct.constructString({
          valid: [
            'room.occupied',
            'room.vacated',
            'member.joined',
            'member.left',
            'client.event',
          ],
          enumName: 'RealtimeWebhookEvent',
        }),
      }),
    }),
    webhookUrl: field({
      required,
      data: mfdocConstruct.constructOrCombination({
        types: [
          string(
            'Receives signed batches of `webhookEvents`. https only (default null).',
          ),
          mfdocConstruct.constructNull({}),
        ],
      }),
    }),
    allowedOrigins: field({
      required,
      data: mfdocConstruct.constructOrCombination({
        types: [stringArray(), mfdocConstruct.constructNull({})],
      }),
    }),
    yjsMode: field({
      required,
      data: mfdocConstruct.constructString({
        valid: ['none', 'relay', 'authority'],
        enumName: 'RealtimeYjsMode',
      }),
    }),
    broadcastOnly: field({
      required,
      data: boolean('No presence or per-member events, for huge rooms.'),
    }),
  };
}

export const kRealtimeRuleSettingsInput = ruleSettingsFields(false);

export const kRealtimeRule = mfdocConstruct.constructObject<IRealtimeRule>({
  name: 'RealtimeRule',
  description: 'Settings for rooms matching a pattern.',
  fields: {
    id: field({required: true, data: string()}),
    projectId: field({required: true, data: kProjectId}),
    groupId: field({required: true, data: string()}),
    pattern: field({required: true, data: kRealtimeRoomPattern}),
    ...ruleSettingsFields(true),
    webhookSecret: field({
      required: false,
      data: string(
        'HMAC secret for webhook signatures. Returned only when it is created or rotated.',
      ),
    }),
    ...kAudit,
  } as never,
});

export {number, string, stringArray, boolean};
