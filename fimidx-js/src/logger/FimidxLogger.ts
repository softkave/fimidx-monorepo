import {FimidxEndpoints} from '../endpoints/fimidxEndpoints.js';
import type {IngestLogsArgs} from '../endpoints/fimidxTypes.js';
import {MfdocEndpointError} from '../endpoints/index.js';
import {
  compileRedactFields,
  DEFAULT_REDACT_VALUE,
  hasRedactFields,
  redactLogFields,
  type CompiledRedactFields,
} from './redactLogFields.js';
import {serializeError, serializeForLog} from './serializeForLog.js';

export interface IFimidxLoggerOptions {
  projectId: string;
  clientToken: string;
  serverURL?: string;

  // Buffering options
  bufferTimeout?: number; // ms, default: 1000
  maxBufferSize?: number; // default: 100

  // Retry options
  maxRetries?: number; // default: 3
  retryDelay?: number; // ms, default: 1000

  // Fallback options
  /**
   * Whether to log to console if an error occurs and logs are not sent to the
   * server. This is to avoid losing logs.
   */
  consoleLogOnError?: boolean; // default: true
  /**
   * Whether to log errors when sending logs to the server fails. This is to
   * help diagnose issues with the server.
   */
  logRemoteErrors?: boolean; // default: false

  // Metadata to include in every log entry
  metadata?: Record<string, any>;

  /**
   * Field names or dotted paths to replace before logs are sent.
   *
   * - `"password"` — any field named `password`, at any depth
   * - `"user.email"` — that exact nested path from the log root
   * - `"items.*.token"` — `token` on every item in `items`
   */
  redactFields?: string[];
  /**
   * Replacement used for redacted values. Default: `'[redacted]'`.
   */
  redactValue?: string;
}

export class FimidxLogger {
  private readonly projectId: string;
  private readonly clientToken: string;
  private readonly serverURL?: string;
  private readonly fimidx: FimidxEndpoints;

  // Buffering
  private buffer: any[] = [];
  private bufferTimeout: number;
  private maxBufferSize: number;
  private readonly pendingSends = new Set<Promise<void>>();
  private flushTimer?: NodeJS.Timeout;

  // Retry configuration
  private maxRetries: number;
  private retryDelay: number;

  // Fallback configuration
  private consoleLogOnError: boolean;
  private logRemoteErrors: boolean;

  // Metadata
  private metadata?: Record<string, any>;

  // Redaction
  private redactFields: string[];
  private compiledRedactFields: CompiledRedactFields;
  private redactValue: string;

  constructor(opts: IFimidxLoggerOptions) {
    // Validate required parameters
    if (!opts.projectId) throw new Error('FimidxLogger: projectId is required');
    if (!opts.clientToken)
      throw new Error('FimidxLogger: clientToken is required');

    // Initialize properties
    this.projectId = opts.projectId;
    this.clientToken = opts.clientToken;
    this.serverURL = opts.serverURL;

    // Buffering defaults
    this.bufferTimeout = opts.bufferTimeout ?? 1000;
    this.maxBufferSize = opts.maxBufferSize ?? 100;

    // Retry defaults
    this.maxRetries = opts.maxRetries ?? 3;
    this.retryDelay = opts.retryDelay ?? 1000;

    // Fallback defaults
    this.consoleLogOnError = opts.consoleLogOnError ?? true;
    this.logRemoteErrors = opts.logRemoteErrors ?? false;

    // Metadata
    this.metadata = opts.metadata;

    // Redaction
    this.redactFields = opts.redactFields ?? [];
    this.compiledRedactFields = compileRedactFields(this.redactFields);
    this.redactValue = opts.redactValue ?? DEFAULT_REDACT_VALUE;

    // Initialize FimidxEndpoints
    this.fimidx = new FimidxEndpoints({
      authToken: this.clientToken,
      ...(this.serverURL ? {serverURL: this.serverURL} : {}),
    });
  }

  // Public API
  log = (entry: any): void => {
    this.addToBuffer(entry);
  };

  logList = (entries: any[]): void => {
    for (const entry of entries) {
      this.addToBuffer(entry);
    }
  };

  flush = async (): Promise<void> => {
    // Automatic flushes may already have drained the buffer into pending requests.
    await Promise.all([...this.pendingSends, this.flushBuffer()]);
  };

  setMetadata = (metadata: Record<string, any>): void => {
    this.metadata = metadata;
  };

  getMetadata = (): Record<string, any> | undefined => {
    return this.metadata;
  };

  mergeMetadata = (metadata: Record<string, any>): void => {
    this.metadata = {...this.metadata, ...metadata};
  };

  setRedactFields = (fields: string[]): void => {
    this.redactFields = fields;
    this.compiledRedactFields = compileRedactFields(fields);
  };

  getRedactFields = (): string[] => {
    return this.redactFields;
  };

  addRedactFields = (fields: string[]): void => {
    this.setRedactFields([...new Set([...this.redactFields, ...fields])]);
  };

  close = async (): Promise<void> => {
    await this.flush();
  };

  // Private methods
  private addToBuffer = (entry: any): void => {
    // Spreading an Error before serialization loses its non-enumerable fields.
    const serialized = this.metadata
      ? serializeForLog({
          ...this.metadata,
          ...(entry instanceof Error ? serializeError(entry) : entry),
        })
      : serializeForLog(entry);
    const logEntry = hasRedactFields(this.compiledRedactFields)
      ? redactLogFields(serialized, this.compiledRedactFields, this.redactValue)
      : serialized;

    this.buffer.push(logEntry);

    // Check if buffer is full and trigger immediate flush
    if (this.buffer.length >= this.maxBufferSize) {
      this.flushBuffer();
    } else {
      // Schedule flush if not already scheduled
      this.scheduleFlush();
    }
  };

  private scheduleFlush = (): void => {
    // Clear existing timer if present
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }

    // Set new timer to flush buffer after timeout
    this.flushTimer = setTimeout(() => {
      this.flushBuffer();
    }, this.bufferTimeout);
  };

  private flushBuffer = async (): Promise<void> => {
    // Clear flush timer
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }

    // If buffer is empty, return immediately
    if (this.buffer.length === 0) {
      return;
    }

    // Take current buffer contents and clear buffer
    const logsToSend = [...this.buffer];
    this.buffer = [];

    const send = this.sendLogs(logsToSend);
    this.pendingSends.add(send);
    try {
      await send;
    } finally {
      this.pendingSends.delete(send);
    }
  };

  private sendLogs = async (logs: any[]): Promise<void> => {
    try {
      await this.retrySend(logs, 0);
    } catch (error) {
      // Log to console if configured
      if (this.consoleLogOnError) {
        console.log('FimidxLogger: Failed to send logs after max retries');
        console.error(error);
        for (const log of logs) {
          console.log(JSON.stringify(serializeForLog(log)));
        }
      }
    }
  };

  private retrySend = async (logs: any[], attempt: number): Promise<void> => {
    try {
      const args: IngestLogsArgs = {
        projectId: this.projectId,
        logs: logs,
      };

      await this.fimidx.logs.ingestLogs(args);
    } catch (error) {
      // Don't retry on authentication or client errors
      if (this.isNonRetryableError(error)) {
        throw error;
      }

      // If max retries exceeded, throw error
      if (attempt >= this.maxRetries) {
        throw error;
      }

      // Log remote error if configured
      if (this.logRemoteErrors) {
        console.error(
          `FimidxLogger: Remote error (attempt ${attempt + 1}/${this.maxRetries + 1}):`,
          error,
        );
      }

      // Calculate delay with exponential backoff
      const delay = this.retryDelay * Math.pow(2, attempt);

      // Wait before retrying
      await new Promise(resolve => setTimeout(resolve, delay));

      // Retry
      return this.retrySend(logs, attempt + 1);
    }
  };

  private isNonRetryableError = (error: any): boolean => {
    if (error instanceof MfdocEndpointError) {
      // Check for authentication errors (401)
      if (error.statusCode === 401) {
        return true;
      }

      // Check for client errors (4xx, except 429 which is retryable)
      if (
        error.statusCode &&
        error.statusCode >= 400 &&
        error.statusCode < 500 &&
        error.statusCode !== 429
      ) {
        return true;
      }
    }

    return false;
  };
}
