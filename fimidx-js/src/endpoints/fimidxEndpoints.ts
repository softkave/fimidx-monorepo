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
  type AddRealtimeKeyArgs,
  type RealtimeKeyResult,
  type AddRealtimeRuleArgs,
  type RealtimeRuleResult,
  type DeleteRealtimeKeyArgs,
  type DeleteRealtimeRuleArgs,
  type DeleteRealtimeSubjectEventsArgs,
  type DeleteRealtimeSubjectEventsResult,
  type GetRealtimeHistoryArgs,
  type GetRealtimeHistoryResult,
  type GetRealtimeKeysArgs,
  type GetRealtimeKeysResult,
  type GetRealtimePresenceArgs,
  type GetRealtimePresenceResult,
  type GetRealtimeRoomsArgs,
  type GetRealtimeRoomsResult,
  type GetRealtimeRulesArgs,
  type GetRealtimeRulesResult,
  type GetRealtimeUsageArgs,
  type GetRealtimeUsageResult,
  type KickRealtimeArgs,
  type PublishRealtimeArgs,
  type PublishRealtimeResult,
  type RevokeRealtimeArgs,
  type UpdateRealtimeKeyArgs,
  type UpdateRealtimeRuleArgs,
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
export class RealtimeEndpoints extends AbstractSdkEndpoints {
  /**
   * Register a public key for verifying realtime tokens. Requires `realtime:configure`.
   */
  addRealtimeKey = async (
    props: AddRealtimeKeyArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<RealtimeKeyResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/keys',
        method: 'POST',
      },
      opts,
    );
  };
  addRealtimeRule = async (
    props: AddRealtimeRuleArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<RealtimeRuleResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rules',
        method: 'POST',
      },
      opts,
    );
  };
  deleteRealtimeKey = async (
    props: DeleteRealtimeKeyArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/keys',
        method: 'DELETE',
      },
      opts,
    );
  };
  deleteRealtimeRule = async (
    props: DeleteRealtimeRuleArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rules',
        method: 'DELETE',
      },
      opts,
    );
  };
  deleteSubjectEvents = async (
    props: DeleteRealtimeSubjectEventsArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<DeleteRealtimeSubjectEventsResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/subjects/delete-events',
        method: 'POST',
      },
      opts,
    );
  };
  getHistory = async (
    props: GetRealtimeHistoryArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetRealtimeHistoryResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rooms/history',
        method: 'POST',
      },
      opts,
    );
  };
  getRealtimeKeys = async (
    props: GetRealtimeKeysArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetRealtimeKeysResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/keys/fetch',
        method: 'POST',
      },
      opts,
    );
  };
  getPresence = async (
    props: GetRealtimePresenceArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetRealtimePresenceResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rooms/presence',
        method: 'POST',
      },
      opts,
    );
  };
  getRooms = async (
    props: GetRealtimeRoomsArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetRealtimeRoomsResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rooms/fetch',
        method: 'POST',
      },
      opts,
    );
  };
  getRealtimeRules = async (
    props: GetRealtimeRulesArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetRealtimeRulesResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rules/fetch',
        method: 'POST',
      },
      opts,
    );
  };
  getUsage = async (
    props: GetRealtimeUsageArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<GetRealtimeUsageResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/usage/fetch',
        method: 'POST',
      },
      opts,
    );
  };
  kick = async (
    props: KickRealtimeArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/kick',
        method: 'POST',
      },
      opts,
    );
  };
  publish = async (
    props: PublishRealtimeArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<PublishRealtimeResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/publish',
        method: 'POST',
      },
      opts,
    );
  };
  revoke = async (
    props: RevokeRealtimeArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<void> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/revoke',
        method: 'POST',
      },
      opts,
    );
  };
  updateRealtimeKey = async (
    props: UpdateRealtimeKeyArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<RealtimeKeyResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/keys/update',
        method: 'POST',
      },
      opts,
    );
  };
  updateRealtimeRule = async (
    props: UpdateRealtimeRuleArgs,
    opts?: MfdocEndpointOpts,
  ): Promise<RealtimeRuleResult> => {
    return this.executeJson(
      {
        data: props,
        path: '/realtime/rules/update',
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
  realtime = new RealtimeEndpoints(this.config, this);
  sourceMaps = new SourceMapsEndpoints(this.config, this);
  logs = new LogsEndpoints(this.config, this);
}
