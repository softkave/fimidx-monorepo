// This file is auto-generated, do not modify directly.
// Reach out to a code owner to suggest changes.

import {
  type MfdocEndpointResultWithBinaryResponse,
  type MfdocEndpointOpts,
  type MfdocEndpointDownloadBinaryOpts,
  type MfdocEndpointUploadBinaryOpts,
} from 'mfdoc-js-sdk-base';
import {AbstractSdkEndpoints} from './AbstractSdkEndpoints.js';
import {
  type AddCallbackArgs,
  type AddCallbackResult,
  type DeleteCallbacksArgs,
  type GetCallbackExecutionsArgs,
  type GetCallbackExecutionsResult,
  type GetCallbacksArgs,
  type GetCallbacksResult,
  type UpdateCallbacksArgs,
  type UpdateCallbacksResult,
  type GetSourceMapUploadTokenArgs,
  type GetSourceMapUploadTokenResult,
  type NotifySourceMapUploadCompleteArgs,
  type IngestLogsArgs,
} from './fimidxTypes.js';

export class CallbacksEndpoints extends AbstractSdkEndpoints {
  /**
   * Add a scheduled HTTP callback.
   */
  addCallback = async (
    props: AddCallbackArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<AddCallbackResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/callbacks',
        method: 'POST',
      },
      opts,
    );
  };
  deleteCallbacks = async (
    props: DeleteCallbacksArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/callbacks',
        method: 'DELETE',
      },
      opts,
    );
  };
  getCallbackExecutions = async (
    props: GetCallbackExecutionsArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetCallbackExecutionsResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/callbacks/executions/fetch',
        method: 'POST',
      },
      opts,
    );
  };
  getCallbacks = async (
    props: GetCallbacksArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetCallbacksResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/callbacks/fetch',
        method: 'POST',
      },
      opts,
    );
  };
  updateCallbacks = async (
    props: UpdateCallbacksArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<UpdateCallbacksResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/callbacks/update',
        method: 'POST',
      },
      opts,
    );
  };
}
export class SourceMapsEndpoints extends AbstractSdkEndpoints {
  /**
   * Get a fimidara token and file path for uploading source maps (upload to filePath).
   */
  getUploadToken = async (
    props: GetSourceMapUploadTokenArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetSourceMapUploadTokenResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/source-maps/upload-token',
        method: 'POST',
      },
      opts,
    );
  };
  notifyUploadComplete = async (
    props: NotifySourceMapUploadCompleteArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/source-maps/upload-complete',
        method: 'POST',
      },
      opts,
    );
  };
}
export class LogsEndpoints extends AbstractSdkEndpoints {
  /**
   * Ingest logs.
   */
  ingestLogs = async (
    props: IngestLogsArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/logs',
        method: 'POST',
      },
      opts,
    );
  };
}
export class FimidxEndpoints extends AbstractSdkEndpoints {
  callbacks = new CallbacksEndpoints(this.config, this);
  sourceMaps = new SourceMapsEndpoints(this.config, this);
  logs = new LogsEndpoints(this.config, this);
}
