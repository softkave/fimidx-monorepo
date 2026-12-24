"use client";

import { useGetRealtimeUsage } from "@/src/lib/clientApi/realtime";
import { useMemo, useState } from "react";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { ComponentListMessage } from "../internal/component-list/component-list-message";
import { WrapLoader } from "../internal/wrap-loader";
import { Button } from "../ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table";
import {
  formatBytes,
  formatCount,
  formatMinutes,
  kUsageRanges,
  quotaRows,
  summarizeUsage,
  usageRangeFor,
} from "./realtimeInspector";

function QuotaCard(props: {
  rows: ReturnType<typeof quotaRows>;
}) {
  if (props.rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 rounded-md border px-4 py-3">
      <h2 className="font-medium">Quota</h2>
      <p className="text-xs text-muted-foreground">
        Limits set for this project. Daily limits reset at 00:00 UTC.
      </p>
      <ul className="flex flex-col gap-2">
        {props.rows.map((row) => (
          <li key={row.label} className="flex flex-col gap-1 text-sm">
            <div className="flex justify-between gap-2">
              <span>{row.label}</span>
              <span className="text-muted-foreground">
                {row.used !== undefined
                  ? `${formatCount(row.used)} of ${formatCount(row.limit)} ${row.unit}`
                  : `${formatCount(row.limit)} ${row.unit}`}
              </span>
            </div>
            {row.percent !== undefined && (
              <div
                className="h-1.5 w-full rounded bg-muted"
                role="progressbar"
                aria-label={row.label}
                aria-valuenow={row.percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={
                    row.percent >= 100
                      ? "h-full rounded bg-destructive"
                      : row.percent >= 80
                        ? "h-full rounded bg-amber-500"
                        : "h-full rounded bg-primary"
                  }
                  style={{ width: `${row.percent}%` }}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Stat(props: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border px-4 py-3">
      <span className="text-sm text-muted-foreground">{props.label}</span>
      <span className="text-xl font-semibold">{props.value}</span>
      {props.hint && (
        <span className="text-xs text-muted-foreground">{props.hint}</span>
      )}
    </div>
  );
}

export function RealtimeUsage(props: { projectId: string }) {
  const { projectId } = props;
  const [rangeDays, setRangeDays] = useState<number>(30);
  // The range is fixed while the page is open, so the SWR key stays stable.
  const range = useMemo(() => usageRangeFor(rangeDays), [rangeDays]);
  const usage = useGetRealtimeUsage(projectId, range.fromDay, range.toDay);

  return (
    <div className="flex flex-col w-full">
      <ComponentListHeader
        title="Usage"
        description="Daily totals for this project, in UTC days. Today's numbers are live."
        button={
          <div className="flex gap-1" role="group" aria-label="Date range">
            {kUsageRanges.map((item) => (
              <Button
                key={item.days}
                variant={item.days === rangeDays ? "secondary" : "outline"}
                aria-pressed={item.days === rangeDays}
                onClick={() => setRangeDays(item.days)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        }
      />
      <WrapLoader
        isLoading={usage.isLoading}
        error={usage.error}
        data={usage.data}
        render={(data) => {
          const today = data.days.find(
            (day) => day.day === new Date().toISOString().slice(0, 10),
          );
          const quota = <QuotaCard rows={quotaRows(data.quota, today)} />;
          if (data.days.length === 0) {
            return (
              <>
                {quota && <div className="px-4">{quota}</div>}
                <ComponentListMessage
                title="No usage yet"
                message="Totals appear once clients connect or your server publishes."
              />
              </>
            );
          }
          const total = summarizeUsage(data.days);
          return (
            <div className="flex flex-col gap-4 px-4 pb-4">
              {quota}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat
                  label="Connections"
                  value={formatCount(total.connections)}
                  hint={`Peak ${formatCount(total.peakConnections)} at once`}
                />
                <Stat
                  label="Connected time"
                  value={formatMinutes(total.connectionMinutes)}
                />
                <Stat
                  label="Publishes"
                  value={formatCount(total.publishes)}
                />
                <Stat
                  label="Messages in / out"
                  value={`${formatCount(total.messagesIn)} / ${formatCount(total.messagesOut)}`}
                  hint={`${formatBytes(total.bytesIn)} in, ${formatBytes(total.bytesOut)} out`}
                />
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Day (UTC)</TableHead>
                    <TableHead className="text-right">Connections</TableHead>
                    <TableHead className="text-right">Peak</TableHead>
                    <TableHead className="text-right">Time</TableHead>
                    <TableHead className="text-right">Publishes</TableHead>
                    <TableHead className="text-right">In</TableHead>
                    <TableHead className="text-right">Out</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...data.days].reverse().map((day) => (
                    <TableRow key={day.day}>
                      <TableCell className="font-mono">{day.day}</TableCell>
                      <TableCell className="text-right">
                        {formatCount(day.connections)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCount(day.peakConnections)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatMinutes(day.connectionMinutes)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCount(day.publishes)}
                      </TableCell>
                      <TableCell
                        className="text-right"
                        title={`${formatCount(day.messagesIn)} messages`}
                      >
                        {formatBytes(day.bytesIn)}
                      </TableCell>
                      <TableCell
                        className="text-right"
                        title={`${formatCount(day.messagesOut)} messages`}
                      >
                        {formatBytes(day.bytesOut)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          );
        }}
      />
    </div>
  );
}
