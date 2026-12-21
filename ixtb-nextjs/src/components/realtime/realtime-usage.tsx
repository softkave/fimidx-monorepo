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
  summarizeUsage,
  usageRangeFor,
} from "./realtimeInspector";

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
          if (data.days.length === 0) {
            return (
              <ComponentListMessage
                title="No usage yet"
                message="Totals appear once clients connect or your server publishes."
              />
            );
          }
          const total = summarizeUsage(data.days);
          return (
            <div className="flex flex-col gap-4 px-4 pb-4">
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
