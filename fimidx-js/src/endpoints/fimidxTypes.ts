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
