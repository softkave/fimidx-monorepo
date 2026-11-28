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
  /** Maximum outbound request duration in milliseconds. */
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
export type Callback = {};
/**
 * Created callback.
 */
export type AddCallbackResult = {
  callback: Callback;
};
export type CallbacksQuery = {
  /**
   * The project ID
   */
  projectId: string;
};
/**
 * Arguments for deleting callbacks.
 */
export type DeleteCallbacksArgs = {
  query: CallbacksQuery;
  deleteMany?: boolean;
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
export type UpdateCallbackFields = {};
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
};
