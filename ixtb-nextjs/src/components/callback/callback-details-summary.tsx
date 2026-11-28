"use client";

import { ICallback } from "fimidx-core/definitions/callback";
import { format } from "date-fns";

function DetailRow(props: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[8rem_1fr] sm:gap-3">
      <dt className="text-sm text-muted-foreground">{props.label}</dt>
      <dd className="text-sm break-words">{props.children}</dd>
    </div>
  );
}

export function CallbackDetailsSummary(props: { callback: ICallback }) {
  const { callback } = props;
  return (
    <div className="flex flex-col gap-4">
      <dl className="flex flex-col gap-3">
        <DetailRow label="Name">
          {callback.name?.trim() ? callback.name : "—"}
        </DetailRow>
        <DetailRow label="Description">
          {callback.description?.trim() ? callback.description : "—"}
        </DetailRow>
        <DetailRow label="URL">{callback.url}</DetailRow>
        <DetailRow label="Method">{callback.method}</DetailRow>
        <DetailRow label="Schedule">
          {callback.timeout
            ? `One-shot at ${format(new Date(callback.timeout), "PPp")}`
            : callback.intervalMs
              ? `Every ${callback.intervalMs}ms from ${
                  callback.intervalFrom
                    ? format(new Date(callback.intervalFrom), "PPp")
                    : "—"
                }`
              : "—"}
        </DetailRow>
        <DetailRow label="Executions">
          {callback.executionCount ?? 0} total · {callback.successCount ?? 0}{" "}
          ok · {callback.errorCount ?? 0} failed
        </DetailRow>
        <DetailRow label="Last run">
          {callback.lastExecutedAt
            ? format(new Date(callback.lastExecutedAt), "PPp")
            : "Never"}
        </DetailRow>
      </dl>
    </div>
  );
}
