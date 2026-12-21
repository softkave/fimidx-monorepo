"use client";

import {
  deleteRealtimeSubjectEvents,
  getRealtimeHistory,
  useGetRealtimeHistory,
  useGetRealtimePresence,
  useGetRealtimeRooms,
} from "@/src/lib/clientApi/realtime";
import { useMutationHandler } from "@/src/lib/clientApi/utils";
import { cn } from "@/src/lib/utils";
import { useState } from "react";
import { toast } from "sonner";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { ComponentListMessage } from "../internal/component-list/component-list-message";
import { useDeleteResourceDialog } from "../internal/delete-resource-dialog";
import { WrapLoader } from "../internal/wrap-loader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RealtimeFormSheet } from "./realtime-form-sheet";
import {
  describeSender,
  formatCount,
  mergeHistoryPages,
  previewData,
} from "./realtimeInspector";

type HistoryResponse = Awaited<ReturnType<typeof getRealtimeHistory>>;

function PresenceTab(props: { projectId: string; room: string }) {
  const presence = useGetRealtimePresence(props.projectId, props.room);
  return (
    <WrapLoader
      isLoading={presence.isLoading}
      error={presence.error}
      data={presence.data}
      render={(data) =>
        data.members.length === 0 ? (
          <ComponentListMessage
            title="Nobody here"
            message="Members appear while they're connected with presence on."
          />
        ) : (
          <ul className="flex flex-col divide-y rounded-md border">
            {data.members.map((member) => (
              <li key={member.sub} className="flex flex-col gap-1 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">
                    {member.info?.name ?? member.sub}
                  </span>
                  {member.info?.name && (
                    <code className="truncate text-xs text-muted-foreground">
                      {member.sub}
                    </code>
                  )}
                  <Badge variant="outline" className="ml-auto">
                    {member.connectionIds.length}{" "}
                    {member.connectionIds.length === 1 ? "tab" : "tabs"}
                  </Badge>
                </div>
                {member.state && (
                  <code className="break-all text-xs text-muted-foreground">
                    {previewData(member.state, 200)}
                  </code>
                )}
              </li>
            ))}
          </ul>
        )
      }
    />
  );
}

function HistoryTab(props: { projectId: string; room: string }) {
  const { projectId, room } = props;
  const latest = useGetRealtimeHistory(projectId, room);
  const [older, setOlder] = useState<HistoryResponse[]>([]);
  const [loading, setLoading] = useState(false);

  async function loadOlder(oldestSeq: string) {
    setLoading(true);
    try {
      const page = await getRealtimeHistory({
        projectId,
        room,
        before: oldestSeq,
      });
      setOlder((pages) => [...pages, page]);
    } catch {
      toast.error("Couldn't load older events");
    } finally {
      setLoading(false);
    }
  }

  return (
    <WrapLoader
      isLoading={latest.isLoading}
      error={latest.error}
      data={latest.data}
      render={(data) => {
        const items = mergeHistoryPages(
          data.items,
          older.map((page) => page.items),
        );
        const oldestPage = older.at(-1) ?? data;
        if (items.length === 0 && !data.gap) {
          return (
            <ComponentListMessage
              title="No events"
              message="Nothing is retained for this room yet."
            />
          );
        }
        return (
          <div className="flex flex-col gap-2">
            {oldestPage.hasMore && items.length > 0 && (
              <Button
                variant="outline"
                disabled={loading}
                onClick={() => loadOlder(items[0].seq)}
              >
                {loading ? "Loading…" : "Load older"}
              </Button>
            )}
            {data.gap && (
              <p className="text-xs text-muted-foreground">
                Some events are missing, e.g. erased on request or trimmed.
              </p>
            )}
            <ol className="flex flex-col divide-y rounded-md border">
              {[...items].reverse().map((item) => (
                <li key={item.seq} className="flex flex-col gap-1 px-3 py-2">
                  <div className="flex items-center gap-2 text-sm">
                    <code className="text-xs text-muted-foreground">
                      #{item.seq}
                    </code>
                    <span className="truncate font-medium">{item.event}</span>
                    <span
                      className="ml-auto text-xs text-muted-foreground"
                      title={new Date(item.at).toISOString()}
                    >
                      {new Date(item.at).toLocaleString()}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    from {describeSender(item.from)}
                  </span>
                  {previewData(item.data) && (
                    <code className="break-all text-xs">
                      {previewData(item.data)}
                    </code>
                  )}
                </li>
              ))}
            </ol>
          </div>
        );
      }}
    />
  );
}

function RoomInspector(props: { projectId: string; room: string }) {
  const [tab, setTab] = useState<"presence" | "history">("presence");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1" role="tablist">
        {(["presence", "history"] as const).map((item) => (
          <Button
            key={item}
            role="tab"
            aria-selected={tab === item}
            variant={tab === item ? "secondary" : "outline"}
            onClick={() => setTab(item)}
          >
            {item === "presence" ? "Presence" : "History"}
          </Button>
        ))}
      </div>
      {tab === "presence" ? (
        <PresenceTab projectId={props.projectId} room={props.room} />
      ) : (
        // Keyed so a different room never shows another room's pages.
        <HistoryTab
          key={props.room}
          projectId={props.projectId}
          room={props.room}
        />
      )}
    </div>
  );
}

function EraseUserEvents(props: { projectId: string }) {
  const { projectId } = props;
  const [sub, setSub] = useState("");
  const erase = useMutationHandler(deleteRealtimeSubjectEvents, {
    onSuccess: (_params, result) => {
      toast.success(
        result.deleted === 1
          ? "Erased 1 event"
          : `Erased ${formatCount(result.deleted)} events`,
      );
      setSub("");
    },
  });
  const trimmed = sub.trim();
  const dialog = useDeleteResourceDialog({
    title: "Erase this user's events",
    description: `Permanently removes every retained event published by "${trimmed}" in this project. Clients that already received them keep them. This can't be undone.`,
    onConfirm: () => erase({ projectId, sub: trimmed }).catch(() => undefined),
  });

  return (
    <div className="mx-4 mt-4 flex flex-col gap-2 rounded-md border px-4 py-3">
      {dialog.DeleteResourceDialog()}
      <h2 className="font-medium">Erase a user&apos;s history</h2>
      <p className="text-sm text-muted-foreground">
        For deletion requests. Needs the configure permission.
      </p>
      <div className="flex gap-2">
        <Input
          aria-label="User ID"
          placeholder="User ID (the token's sub)"
          value={sub}
          onChange={(event) => setSub(event.target.value)}
        />
        <Button
          variant="outline"
          disabled={!trimmed}
          onClick={dialog.trigger}
        >
          Erase
        </Button>
      </div>
    </div>
  );
}

export function RealtimeRooms(props: { projectId: string }) {
  const { projectId } = props;
  const [filter, setFilter] = useState("");
  const [pattern, setPattern] = useState<string | undefined>();
  // Cursors of the pages visited so far; the last one is the current page.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [selected, setSelected] = useState<string | null>(null);
  const rooms = useGetRealtimeRooms(projectId, pattern, cursors.at(-1));

  function applyFilter() {
    setPattern(filter.trim() || undefined);
    setCursors([undefined]);
  }

  return (
    <div className="flex flex-col w-full">
      <ComponentListHeader
        title="Rooms"
        description="Rooms with someone connected right now. Select one to see who's there and what it retains."
        button={
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              applyFilter();
            }}
          >
            <Input
              aria-label="Room pattern"
              placeholder="doc:*"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <Button type="submit" variant="outline">
              Filter
            </Button>
          </form>
        }
      />
      <WrapLoader
        isLoading={rooms.isLoading}
        error={rooms.error}
        data={rooms.data}
        render={(data) =>
          data.rooms.length === 0 ? (
            <ComponentListMessage
              title="No active rooms"
              message={
                pattern
                  ? "No connected room matches that pattern."
                  : "Rooms show up while clients are connected."
              }
            />
          ) : (
            <div className="flex flex-col w-full">
              {data.rooms.map((item) => (
                <button
                  key={item.room}
                  type="button"
                  onClick={() => setSelected(item.room)}
                  className={cn(
                    "flex items-center gap-2 border-b px-4 py-3 text-left hover:bg-muted/50",
                    selected === item.room && "bg-muted",
                  )}
                >
                  <code className="flex-1 truncate">{item.room}</code>
                  <Badge variant="secondary">
                    {formatCount(item.connections)}{" "}
                    {item.connections === 1 ? "connection" : "connections"}
                  </Badge>
                </button>
              ))}
              {(cursors.length > 1 || data.cursor) && (
                <div className="flex justify-between px-4 py-3">
                  <Button
                    variant="outline"
                    disabled={cursors.length === 1}
                    onClick={() => setCursors((all) => all.slice(0, -1))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!data.cursor}
                    onClick={() =>
                      data.cursor &&
                      setCursors((all) => [...all, data.cursor ?? undefined])
                    }
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
          )
        }
      />
      <EraseUserEvents projectId={projectId} />
      <RealtimeFormSheet
        isOpen={selected !== null}
        onOpenChange={(open) => !open && setSelected(null)}
        title={selected ?? ""}
        description="Refreshes every few seconds."
      >
        {selected !== null && (
          <RoomInspector key={selected} projectId={projectId} room={selected} />
        )}
      </RealtimeFormSheet>
    </div>
  );
}
