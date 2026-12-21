// This file is auto-generated, do not modify directly.
// Reach out to a code owner to suggest changes.

export type CallbackRequestHeaders = {};
/**
 * Arguments for adding a callback.
 */
export type AddCallbackArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Callback URL.
   */
  url: string;
  /**
   * HTTP method.
   */
  method: string;
  /**
   * Callback name.
   */
  name?: string;
  /**
   * Callback description.
   */
  description?: string;
  requestHeaders?: CallbackRequestHeaders;
  /**
   * Request body.
   */
  requestBody?: string;
  /**
   * ISO datetime for one-shot execution.
   */
  timeout?: string;
  /**
   * Maximum outbound request duration in milliseconds.
   */
  requestTimeoutMs?: number;
  /**
   * ISO datetime when interval starts.
   */
  intervalFrom?: string;
  /**
   * Interval between executions in ms.
   */
  intervalMs?: number;
  /**
   * Idempotency key.
   */
  idempotencyKey?: string;
};
export type Callback = {
  id: string;
  /**
   * The date or number timestamp
   */
  createdAt: string | number;
  /**
   * The date or number timestamp
   */
  updatedAt: string | number;
  groupId: string;
  projectId: string;
  name: string;
  description?: string | null;
  createdBy: string;
  createdByType: string;
  updatedBy: string;
  updatedByType: string;
  url: string;
  method: string;
  requestHeaders: CallbackRequestHeaders | null;
  requestBody: string | null;
  /**
   * The date or number timestamp or null
   */
  lastExecutedAt: string | number | null;
  /**
   * The date or number timestamp or null
   */
  lastSuccessAt: string | number | null;
  /**
   * The date or number timestamp or null
   */
  lastErrorAt: string | number | null;
  /**
   * The date or number timestamp or null
   */
  timeout: string | number | null;
  requestTimeoutMs: number;
  /**
   * The date or number timestamp or null
   */
  intervalFrom: string | number | null;
  intervalMs: number | null;
  idempotencyKey: string | null;
  signingSecret?: string;
  executionCount: number;
  successCount: number;
  errorCount: number;
};
/**
 * Created callback.
 */
export type AddCallbackResult = {
  callback: Callback;
};
export type AddRealtimeKeyArgs = {
  /**
   * The project ID
   */
  projectId: string;
  name: string;
  /**
   * Raw Ed25519 public key, base64url (JWK `x`).
   */
  publicKey: string;
  /**
   * Defaults to `fimidx:project:<projectId>`.
   */
  issuer?: string;
  /**
   * Origins like https://app.example.com (no path).
   */
  allowedOrigins?: Array<string>;
  allowNoOrigin?: boolean;
};
export type RealtimeKeyStatus = 'active' | 'disabled';
/**
 * A public key that verifies realtime tokens for a project.
 */
export type RealtimeKey = {
  id: string;
  /**
   * The project ID
   */
  projectId: string;
  groupId: string;
  /**
   * Key ID to put in the token header.
   */
  kid: string;
  name: string;
  /**
   * Raw Ed25519 public key, base64url (JWK `x`).
   */
  publicKey: string;
  /**
   * Expected `iss` claim for tokens signed with this key.
   */
  issuer: string;
  status: RealtimeKeyStatus;
  /**
   * Browser origins allowed to connect.
   */
  allowedOrigins: Array<string>;
  /**
   * Allow clients that send no Origin header.
   */
  allowNoOrigin: boolean;
  /**
   * The ISO 8601 date string
   */
  createdAt: string;
  /**
   * The ISO 8601 date string
   */
  updatedAt: string;
  createdBy: string;
  createdByType: string;
  updatedBy: string;
  updatedByType: string;
};
export type RealtimeKeyResult = {
  /**
   * A public key that verifies realtime tokens for a project.
   */
  key: RealtimeKey;
};
export type RealtimeHistorySettings = {
  /**
   * 1 to 10,000 messages.
   */
  maxLength: number;
  /**
   * 60 seconds to 7 days.
   */
  retentionSec: number;
};
export type RealtimeWebhookEvent =
  | 'room.occupied'
  | 'room.vacated'
  | 'member.joined'
  | 'member.left'
  | 'client.event';
export type RealtimeYjsMode = 'none' | 'relay' | 'authority';
export type AddRealtimeRuleArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.
   */
  pattern: string;
  /**
   * Clients with a publish grant may publish (default false).
   */
  clientPublish?: boolean;
  /**
   * Track presence (default false).
   */
  presence?: boolean;
  history?: RealtimeHistorySettings | null;
  maxMembers?: number | null;
  /**
   * Largest message payload (default 65536).
   */
  maxPayloadBytes?: number;
  /**
   * Client publishes per second per connection (default 20).
   */
  publishRatePerSec?: number;
  webhookEvents?: Array<RealtimeWebhookEvent>;
  /**
   * Receives signed batches of `webhookEvents`. https only (default null).
   */
  webhookUrl?: string | null;
  allowedOrigins?: Array<string> | null;
  yjsMode?: RealtimeYjsMode;
  /**
   * No presence or per-member events, for huge rooms.
   */
  broadcastOnly?: boolean;
};
/**
 * Settings for rooms matching a pattern.
 */
export type RealtimeRule = {
  id: string;
  /**
   * The project ID
   */
  projectId: string;
  groupId: string;
  /**
   * Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.
   */
  pattern: string;
  /**
   * Clients with a publish grant may publish (default false).
   */
  clientPublish: boolean;
  /**
   * Track presence (default false).
   */
  presence: boolean;
  history: RealtimeHistorySettings | null;
  maxMembers: number | null;
  /**
   * Largest message payload (default 65536).
   */
  maxPayloadBytes: number;
  /**
   * Client publishes per second per connection (default 20).
   */
  publishRatePerSec: number;
  webhookEvents: Array<RealtimeWebhookEvent>;
  /**
   * Receives signed batches of `webhookEvents`. https only (default null).
   */
  webhookUrl: string | null;
  allowedOrigins: Array<string> | null;
  yjsMode: RealtimeYjsMode;
  /**
   * No presence or per-member events, for huge rooms.
   */
  broadcastOnly: boolean;
  /**
   * HMAC secret for webhook signatures. Returned only when it is created or rotated.
   */
  webhookSecret?: string;
  /**
   * The ISO 8601 date string
   */
  createdAt: string;
  /**
   * The ISO 8601 date string
   */
  updatedAt: string;
  createdBy: string;
  createdByType: string;
  updatedBy: string;
  updatedByType: string;
};
export type RealtimeRuleResult = {
  /**
   * Settings for rooms matching a pattern.
   */
  rule: RealtimeRule;
};
export type StringMetaQuery = {
  eq?: string;
  neq?: string;
  in?: Array<string>;
  not_in?: Array<string>;
  like?: string;
};
export type Duration = {
  years?: number;
  months?: number;
  weeks?: number;
  days?: number;
  hours?: number;
  minutes?: number;
  seconds?: number;
  milliseconds?: number;
};
export type NumberMetaQuery = {
  eq?: number | string;
  neq?: number | string;
  in?: Array<number | string>;
  not_in?: Array<number | string>;
  gt?: string | number | Duration;
  gte?: string | number | Duration;
  lt?: string | number | Duration;
  lte?: string | number | Duration;
  between?: Array<string | number | Duration>;
};
export type ObjRecordQueryEq = {
  op: 'eq';
  field: string;
  value: string | number | boolean;
};
export type ObjRecordQueryNeq = {
  op: 'neq';
  field: string;
  value: string | number;
};
export type ObjRecordQueryGt = {
  op: 'gt';
  field: string;
  value: string | number | Duration;
};
export type ObjRecordQueryGte = {
  op: 'gte';
  field: string;
  value: string | number | Duration;
};
export type ObjRecordQueryLt = {
  op: 'lt';
  field: string;
  value: string | number | Duration;
};
export type ObjRecordQueryLte = {
  op: 'lte';
  field: string;
  value: string | number | Duration;
};
export type ObjRecordQueryLike = {
  op: 'like';
  field: string;
  value: string;
  caseSensitive?: boolean;
};
export type ObjRecordQueryIn = {
  op: 'in';
  field: string;
  value: Array<string | number>;
};
export type ObjRecordQueryNotIn = {
  op: 'not_in';
  field: string;
  value: Array<string | number>;
};
export type ObjRecordQueryBetween = {
  op: 'between';
  field: string;
  value: Array<string | number | Duration>;
};
export type ObjRecordQueryExists = {
  op: 'exists';
  field: string;
  value: boolean;
};
export type CallbacksQuery = {
  projectId: string;
  id?: StringMetaQuery;
  createdAt?: NumberMetaQuery;
  updatedAt?: NumberMetaQuery;
  createdBy?: StringMetaQuery;
  updatedBy?: StringMetaQuery;
  idempotencyKey?: StringMetaQuery;
  url?: StringMetaQuery;
  method?: StringMetaQuery;
  requestHeaders?: Array<
    | ObjRecordQueryEq
    | ObjRecordQueryNeq
    | ObjRecordQueryGt
    | ObjRecordQueryGte
    | ObjRecordQueryLt
    | ObjRecordQueryLte
    | ObjRecordQueryLike
    | ObjRecordQueryIn
    | ObjRecordQueryNotIn
    | ObjRecordQueryBetween
    | ObjRecordQueryExists
  >;
  requestBody?: Array<
    | ObjRecordQueryEq
    | ObjRecordQueryNeq
    | ObjRecordQueryGt
    | ObjRecordQueryGte
    | ObjRecordQueryLt
    | ObjRecordQueryLte
    | ObjRecordQueryLike
    | ObjRecordQueryIn
    | ObjRecordQueryNotIn
    | ObjRecordQueryBetween
    | ObjRecordQueryExists
  >;
  timeout?: NumberMetaQuery;
  intervalFrom?: NumberMetaQuery;
  intervalMs?: NumberMetaQuery;
  lastExecutedAt?: NumberMetaQuery;
  lastSuccessAt?: NumberMetaQuery;
  lastErrorAt?: NumberMetaQuery;
  name?: StringMetaQuery;
};
/**
 * Arguments for deleting callbacks.
 */
export type DeleteCallbacksArgs = {
  query: CallbacksQuery;
  deleteMany?: boolean;
};
export type DeleteRealtimeKeyArgs = {
  /**
   * The project ID
   */
  projectId: string;
  keyId: string;
};
export type DeleteRealtimeRuleArgs = {
  /**
   * The project ID
   */
  projectId: string;
  ruleId: string;
};
export type DeleteRealtimeSubjectEventsArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Token subject.
   */
  sub: string;
};
export type DeleteRealtimeSubjectEventsResult = {
  /**
   * How many retained events were removed.
   */
  deleted: number;
};
export type ObjectSort = {
  field: string;
  direction: 'asc' | 'desc';
};
/**
 * Arguments for listing callback executions.
 */
export type GetCallbackExecutionsArgs = {
  /**
   * Callback ID.
   */
  callbackId: string;
  page?: number;
  limit?: number;
  sort?: Array<ObjectSort>;
};
export type CallbackExecution = {};
/**
 * Listed executions.
 */
export type GetCallbackExecutionsResult = {
  executions: Array<CallbackExecution>;
  page: number;
  limit: number;
  hasMore: boolean;
};
/**
 * Arguments for listing callbacks.
 */
export type GetCallbacksArgs = {
  query: CallbacksQuery;
  page?: number;
  limit?: number;
  sort?: Array<ObjectSort>;
};
/**
 * Listed callbacks.
 */
export type GetCallbacksResult = {
  callbacks: Array<Callback>;
  page: number;
  limit: number;
  hasMore: boolean;
};
export type GetRealtimeHistoryArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Room name, e.g. `doc:123`. Matches `^[\w:.\-]{1,200}$`; `$` is reserved.
   */
  room: string;
  /**
   * Only events older than this `seq`. Default: the latest.
   */
  before?: string;
  /**
   * 1 to 500 (default 50), also capped by the rule.
   */
  limit?: number;
};
/**
 * Display info the token carried.
 */
export type RealtimeMemberInfo = {
  name?: string;
  color?: string;
  avatar?: string;
};
/**
 * A user connection, or `server: true` for backend publishes.
 */
export type RealtimeHistorySender = {
  sub?: string;
  connectionId?: string;
  /**
   * Display info the token carried.
   */
  info?: RealtimeMemberInfo;
  server?: boolean;
};
export type RealtimeHistoryItem = {
  /**
   * Room sequence number.
   */
  seq: string;
  event: string;
  data?: unknown;
  /**
   * A user connection, or `server: true` for backend publishes.
   */
  from: RealtimeHistorySender;
  /**
   * Unix time in milliseconds.
   */
  at: number;
};
export type GetRealtimeHistoryResult = {
  items: Array<RealtimeHistoryItem>;
  /**
   * Older retained events exist before the first item.
   */
  hasMore: boolean;
  /**
   * Events are missing inside the range or at the head.
   */
  gap: boolean;
  epoch: string | null;
  headSeq: string | null;
};
export type GetRealtimeKeysArgs = {
  /**
   * The project ID
   */
  projectId: string;
};
export type GetRealtimeKeysResult = {
  /**
   * [Array] A public key that verifies realtime tokens for a project.
   */
  keys: Array<RealtimeKey>;
};
export type GetRealtimePresenceArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Room name, e.g. `doc:123`. Matches `^[\w:.\-]{1,200}$`; `$` is reserved.
   */
  room: string;
};
export type RealtimePresenceMember = {
  /**
   * Token subject.
   */
  sub: string;
  /**
   * All of this user's connections in the room.
   */
  connectionIds: Array<string>;
  /**
   * Display info the token carried.
   */
  info?: RealtimeMemberInfo;
  state?: unknown;
};
export type GetRealtimePresenceResult = {
  members: Array<RealtimePresenceMember>;
};
export type GetRealtimeRoomsArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.
   */
  pattern?: string;
  /**
   * From the previous page.
   */
  cursor?: string;
  /**
   * 1 to 500, default 100.
   */
  limit?: number;
};
export type RealtimeActiveRoom = {
  /**
   * Room name, e.g. `doc:123`. Matches `^[\w:.\-]{1,200}$`; `$` is reserved.
   */
  room: string;
  connections: number;
};
export type GetRealtimeRoomsResult = {
  rooms: Array<RealtimeActiveRoom>;
  cursor: string | null;
};
export type GetRealtimeRulesArgs = {
  /**
   * The project ID
   */
  projectId: string;
};
export type GetRealtimeRulesResult = {
  /**
   * [Array] Settings for rooms matching a pattern.
   */
  rules: Array<RealtimeRule>;
};
export type GetRealtimeUsageArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Inclusive UTC date, `YYYY-MM-DD`.
   */
  fromDay?: string;
  /**
   * Inclusive UTC date, `YYYY-MM-DD`.
   */
  toDay?: string;
};
/**
 * Totals for one UTC day.
 */
export type RealtimeUsageDay = {
  /**
   * UTC date, `YYYY-MM-DD`.
   */
  day: string;
  connectionMs: number;
  connectionMinutes: number;
  /**
   * Authenticated connections opened.
   */
  connections: number;
  /**
   * Most connections open at once.
   */
  peakConnections: number;
  /**
   * Frames from clients.
   */
  messagesIn: number;
  bytesIn: number;
  /**
   * Frames to clients.
   */
  messagesOut: number;
  bytesOut: number;
  /**
   * Accepted publishes from clients and your server.
   */
  publishes: number;
};
/**
 * Limits your operator set for this project. `null` means the platform default applies.
 */
export type RealtimeQuota = {
  /**
   * Concurrent connections.
   */
  maxConnections: number | null;
  /**
   * Project-wide client publishes per second.
   */
  messagesPerSec: number | null;
  /**
   * Project-wide inbound payload bytes per second.
   */
  bytesPerSec: number | null;
  /**
   * Accepted publishes per UTC day.
   */
  dailyPublishes: number | null;
  /**
   * Connection minutes per UTC day.
   */
  dailyConnectionMinutes: number | null;
};
export type GetRealtimeUsageResult = {
  /**
   * [Array] Totals for one UTC day.
   */
  days: Array<RealtimeUsageDay>;
  /**
   * Limits your operator set for this project. `null` means the platform default applies.
   */
  quota: RealtimeQuota;
};
/**
 * Arguments for getting a source map upload token.
 */
export type GetSourceMapUploadTokenArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Repo identifier for the source map.
   */
  repoIdentifier: string;
  /**
   * Version for the source map.
   */
  version: string;
};
/**
 * Token and fimidara file path for uploading the source map zip.
 */
export type GetSourceMapUploadTokenResult = {
  /**
   * fimidara auth token for upload.
   */
  token: string;
  /**
   * Full fimidara file path to upload the zip to.
   */
  filePath: string;
};
export type InputLogRecord = {};
/**
 * The schema for ingesting logs.
 */
export type IngestLogsArgs = {
  /**
   * The project ID
   */
  projectId: string;
  logs: Array<InputLogRecord>;
};
export type KickRealtimeArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Room name, e.g. `doc:123`. Matches `^[\w:.\-]{1,200}$`; `$` is reserved.
   */
  room?: string;
  /**
   * Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.
   */
  roomPattern?: string;
  /**
   * Token subject.
   */
  sub?: string;
  connectionId?: string;
  /**
   * Token ID.
   */
  jti?: string;
  /**
   * App close code, 4500 to 4999 (default 4500).
   */
  code?: number;
  /**
   * Up to 120 characters (default "kicked").
   */
  reason?: string;
};
/**
 * Arguments for notifying source map upload complete
 */
export type NotifySourceMapUploadCompleteArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * Repo identifier for the source map
   */
  repoIdentifier: string;
  /**
   * Version for the source map
   */
  version: string;
  /**
   * Whether the uploaded file is a zip
   */
  isZip: boolean;
};
/**
 * Set exactly one of `room` or `toUsers`.
 */
export type RealtimeServerMessage = {
  /**
   * Room name, e.g. `doc:123`. Matches `^[\w:.\-]{1,200}$`; `$` is reserved.
   */
  room?: string;
  /**
   * Deliver to each `user:<sub>` room instead (max 100).
   */
  toUsers?: Array<string>;
  /**
   * Event name, [A-Za-z0-9_.:-]. `server.` and `fimidx.` are allowed here.
   */
  event: string;
  data?: unknown;
  /**
   * Stable ID; retries return the first result.
   */
  id?: string;
  /**
   * This connection gets a `cursor` instead of the message.
   */
  excludeConnectionId?: string;
  /**
   * Not sequenced or stored.
   */
  ephemeral?: boolean;
};
export type PublishRealtimeArgs = {
  /**
   * The project ID
   */
  projectId: string;
  /**
   * [Array] Set exactly one of `room` or `toUsers`.
   */
  messages: Array<RealtimeServerMessage>;
};
export type RealtimePublishStatus =
  'published' | 'duplicate' | 'ephemeral' | 'error';
export type RealtimePublishError = {
  code: string;
  message: string;
  retryable: boolean;
};
/**
 * `published`/`duplicate` carry `epoch` and `seq`; `error` carries `error`.
 */
export type RealtimePublishResult = {
  /**
   * Room name, e.g. `doc:123`. Matches `^[\w:.\-]{1,200}$`; `$` is reserved.
   */
  room: string;
  status: RealtimePublishStatus;
  epoch?: string;
  seq?: string;
  error?: RealtimePublishError;
};
export type PublishRealtimeResult = {
  /**
   * One per target room, in request order.
   */
  results: Array<RealtimePublishResult>;
};
export type RevokeRealtimeArgs = {
  /**
   * The project ID
   */
  projectId: string;
  jti?: string;
  sub?: string;
  /**
   * Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.
   */
  roomPattern?: string;
};
export type UpdateCallbackFields = {
  name?: string;
  description?: string | null;
  url?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  requestHeaders?: CallbackRequestHeaders | null;
  requestBody?: string | null;
  timeout?: string | null;
  requestTimeoutMs?: number;
  intervalFrom?: string | null;
  intervalMs?: number | null;
  rotateSigningSecret?: boolean;
};
/**
 * Arguments for updating callbacks.
 */
export type UpdateCallbacksArgs = {
  query: CallbacksQuery;
  update: UpdateCallbackFields;
};
/**
 * Update result.
 */
export type UpdateCallbacksResult = {
  success: boolean;
  callback?: Callback;
};
export type UpdateRealtimeKeyFields = {
  name?: string;
  status?: RealtimeKeyStatus;
  /**
   * Origins like https://app.example.com (no path).
   */
  allowedOrigins?: Array<string>;
  allowNoOrigin?: boolean;
};
export type UpdateRealtimeKeyArgs = {
  /**
   * The project ID
   */
  projectId: string;
  keyId: string;
  update: UpdateRealtimeKeyFields;
};
export type UpdateRealtimeRuleFields = {
  /**
   * Room pattern of literal segments or `*` (exactly one segment), e.g. `doc:*`.
   */
  pattern?: string;
  /**
   * Clients with a publish grant may publish (default false).
   */
  clientPublish?: boolean;
  /**
   * Track presence (default false).
   */
  presence?: boolean;
  history?: RealtimeHistorySettings | null;
  maxMembers?: number | null;
  /**
   * Largest message payload (default 65536).
   */
  maxPayloadBytes?: number;
  /**
   * Client publishes per second per connection (default 20).
   */
  publishRatePerSec?: number;
  webhookEvents?: Array<RealtimeWebhookEvent>;
  /**
   * Receives signed batches of `webhookEvents`. https only (default null).
   */
  webhookUrl?: string | null;
  allowedOrigins?: Array<string> | null;
  yjsMode?: RealtimeYjsMode;
  /**
   * No presence or per-member events, for huge rooms.
   */
  broadcastOnly?: boolean;
  /**
   * Issue a new webhook signing secret, returned once in the response.
   */
  rotateWebhookSecret?: boolean;
};
export type UpdateRealtimeRuleArgs = {
  /**
   * The project ID
   */
  projectId: string;
  ruleId: string;
  update: UpdateRealtimeRuleFields;
};
