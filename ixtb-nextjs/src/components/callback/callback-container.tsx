"use client";

import { useGetCallbacks } from "@/src/lib/clientApi/callback";
import { ICallback } from "fimidx-core/definitions/callback";
import { useCallback, useMemo } from "react";
import { renderNotFoundError } from "../internal/page-not-found";
import { WrapLoader } from "../internal/wrap-loader";
import { CallbackDetail } from "./callback-detail";
import type { CallbackTab } from "./callback-tabs";

export interface ICallbackContainerRenderProps {
  callback: ICallback;
}

export interface ICallbackContainerProps {
  projectId: string;
  callbackId: string;
  orgId: string;
  tab: CallbackTab;
  render?: (response: ICallbackContainerRenderProps) => React.ReactNode;
  renderLoading?: () => React.ReactNode;
  renderError?: (error: unknown) => React.ReactNode;
}

const kCallbackNotFoundMessage = "Callback not found";

export function CallbackContainer(props: ICallbackContainerProps) {
  const { projectId, callbackId, orgId, tab, renderLoading, renderError } =
    props;

  const args = useMemo(
    () => ({
      page: 1,
      limit: 1,
      query: {
        projectId,
        id: {
          eq: callbackId,
        },
      },
    }),
    [callbackId, projectId]
  );

  const callbacksHook = useGetCallbacks(args);

  const error =
    callbacksHook.error ||
    (!callbacksHook.isLoading &&
    callbacksHook.data &&
    callbacksHook.data.callbacks.length === 0
      ? new Error(kCallbackNotFoundMessage)
      : undefined);
  const isLoading = callbacksHook.isLoading;
  const data = useMemo((): ICallbackContainerRenderProps | undefined => {
    if (callbacksHook.data?.callbacks[0]) {
      return {
        callback: callbacksHook.data.callbacks[0],
      };
    }
  }, [callbacksHook.data]);

  const defaultRender = useCallback(
    (response: ICallbackContainerRenderProps) => (
      <CallbackDetail
        callback={response.callback}
        orgId={orgId}
        projectId={projectId}
        tab={tab}
      />
    ),
    [orgId, projectId, tab]
  );

  const defaultRenderError = useCallback(
    (err: unknown) =>
      renderNotFoundError({
        error: err,
        notFoundMessage: kCallbackNotFoundMessage,
        title: "Callback not found",
        description:
          "This callback may have been deleted or you may not have access to it.",
      }),
    []
  );

  const render = props.render || defaultRender;

  return (
    <WrapLoader
      data={data}
      error={error}
      isLoading={isLoading}
      render={render}
      renderLoading={renderLoading}
      renderError={renderError ?? defaultRenderError}
    />
  );
}
