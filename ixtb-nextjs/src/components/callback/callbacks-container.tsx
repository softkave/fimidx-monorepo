"use client";

import { useGetCallbacks } from "@/src/lib/clientApi/callback.ts";
import { cn } from "@/src/lib/utils.ts";
import { ICallback } from "fimidx-core/definitions/callback";
import { useState } from "react";
import { ComponentListMessage } from "../internal/component-list/component-list-message.tsx";
import UnknownCountListPagination from "../internal/unknown-count-list-pagination.tsx";
import { WrapLoader } from "../internal/wrap-loader.tsx";
import { CallbacksList } from "./callbacks-list.tsx";

export interface ICallbacksListContainerProps {
  render?: (callbacks: ICallback[]) => React.ReactNode;
  showNoCallbacksMessage?: boolean;
  className?: string;
  callbacksContainerClassName?: string;
  projectId: string;
  orgId: string;
}

export function CallbacksListContainer({
  render: inputRender,
  showNoCallbacksMessage = true,
  className,
  callbacksContainerClassName,
  projectId,
  orgId,
}: ICallbacksListContainerProps) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const callbacksHook = useGetCallbacks({
    page,
    limit: pageSize,
    query: {
      projectId,
    },
  });

  const defaultRender = (callbacks: ICallback[]) => {
    return <CallbacksList callbacks={callbacks} orgId={orgId} />;
  };

  const render = inputRender ?? defaultRender;

  return (
    <div className={cn("flex flex-col items-center w-full", className)}>
      <WrapLoader
        isLoading={callbacksHook.isLoading}
        error={callbacksHook.error}
        data={callbacksHook.data}
        render={(data) =>
          data.callbacks.length === 0 && showNoCallbacksMessage ? (
            <ComponentListMessage
              title="No callbacks"
              message="Create a callback to get started"
            />
          ) : (
            <div
              className={cn(
                "flex flex-col items-center w-full",
                callbacksContainerClassName
              )}
            >
              {render(data.callbacks)}
              <UnknownCountListPagination
                hasMore={data.hasMore}
                page={page}
                pageSize={pageSize}
                disabled={callbacksHook.isLoading}
                setPage={setPage}
                setPageSize={setPageSize}
                className="py-4"
              />
            </div>
          )
        }
      />
    </div>
  );
}
