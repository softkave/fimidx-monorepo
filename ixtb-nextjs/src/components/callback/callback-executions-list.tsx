"use client";

import { useGetCallbackExecutions } from "@/src/lib/clientApi/callback";
import { format } from "date-fns";
import { useState } from "react";
import { ComponentListMessage } from "../internal/component-list/component-list-message";
import UnknownCountListPagination from "../internal/unknown-count-list-pagination";
import { WrapLoader } from "../internal/wrap-loader";
import { Badge } from "../ui/badge";

export function CallbackExecutionsList(props: {
  callbackId: string;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const hook = useGetCallbackExecutions({
    callbackId: props.callbackId,
    page,
    limit: pageSize,
  });

  return (
    <WrapLoader
      isLoading={hook.isLoading}
      error={hook.error}
      data={hook.data}
      render={(data) =>
        data.executions.length === 0 ? (
          <ComponentListMessage
            title="No executions yet"
            message="Executions appear after this callback fires."
          />
        ) : (
          <div className="flex flex-col gap-3 w-full">
            {data.executions.map((execution) => (
              <div
                key={execution.id}
                className="border rounded-md p-3 flex flex-col gap-1"
              >
                <div className="flex flex-wrap gap-2 items-center">
                  <Badge
                    variant={execution.error ? "destructive" : "default"}
                  >
                    {execution.error
                      ? "Error"
                      : `HTTP ${execution.responseStatusCode ?? "—"}`}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    {format(new Date(execution.executedAt), "PPp")}
                  </span>
                </div>
                {execution.error ? (
                  <p className="text-sm text-destructive">{execution.error}</p>
                ) : null}
                {execution.responseBodyRaw ? (
                  <pre className="text-xs bg-muted/40 p-2 rounded overflow-x-auto max-h-40">
                    {execution.responseBodyRaw.slice(0, 2000)}
                  </pre>
                ) : null}
              </div>
            ))}
            <UnknownCountListPagination
              hasMore={data.hasMore}
              page={page}
              pageSize={pageSize}
              disabled={hook.isLoading}
              setPage={setPage}
              setPageSize={setPageSize}
              className="py-2"
            />
          </div>
        )
      }
    />
  );
}
