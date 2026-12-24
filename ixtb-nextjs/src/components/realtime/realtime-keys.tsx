"use client";

import {
  deleteRealtimeKey,
  updateRealtimeKey,
  useGetRealtimeKeys,
} from "@/src/lib/clientApi/realtime";
import { useMutationHandler } from "@/src/lib/clientApi/utils";
import type { IRealtimeKey } from "fimidx-core/definitions/realtime";
import { kRealtimeLimits } from "fimidx-core/definitions/realtime";
import { Ellipsis, PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { ComponentListMessage } from "../internal/component-list/component-list-message";
import { Copyable } from "../internal/copyable";
import { useDeleteResourceDialog } from "../internal/delete-resource-dialog";
import { WrapLoader } from "../internal/wrap-loader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { RealtimeFormSheet } from "./realtime-form-sheet";
import { RealtimeKeyForm } from "./realtime-key-form";

const kSignerSnippet = `import {generateRealtimeKeyPair} from 'fimidx/realtime/server';

// Run once; paste publicKey here and keep privateKey in your server's secrets.
const {publicKey, privateKey} = generateRealtimeKeyPair();`;

function RealtimeKeyItem(props: {
  projectId: string;
  realtimeKey: IRealtimeKey;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { projectId, realtimeKey, onEdit, onChanged } = props;
  const isActive = realtimeKey.status === "active";
  const update = useMutationHandler(updateRealtimeKey, {
    onSuccess: onChanged,
  });
  const remove = useMutationHandler(deleteRealtimeKey, {
    onSuccess: () => {
      toast.success("Key deleted");
      onChanged();
    },
  });
  const deleteDialog = useDeleteResourceDialog({
    title: "Delete key",
    description: isActive
      ? "Tokens signed with this key stop working immediately, and connected clients are disconnected. Disable it first to check nothing still uses it."
      : "This key is already disabled. Delete it permanently?",
    onConfirm: () =>
      remove({ projectId, keyId: realtimeKey.id }).catch(() => undefined),
  });

  return (
    <div className="flex flex-col gap-2 border-b px-4 py-3">
      {deleteDialog.DeleteResourceDialog()}
      <div className="flex items-center gap-2">
        <span className="font-medium flex-1 truncate">{realtimeKey.name}</span>
        <Badge variant={isActive ? "secondary" : "outline"}>
          {realtimeKey.status}
        </Badge>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="icon" aria-label="Key actions">
                <Ellipsis className="w-4 h-4" />
              </Button>
            }
          />
          <DropdownMenuContent>
            <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                update({
                  projectId,
                  keyId: realtimeKey.id,
                  update: { status: isActive ? "disabled" : "active" },
                }).catch(() => undefined)
              }
            >
              {isActive ? "Disable" : "Enable"}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={deleteDialog.trigger}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Copyable produceText={() => realtimeKey.kid}>
        <span className="text-sm text-muted-foreground">
          kid <code className="font-mono">{realtimeKey.kid}</code>
        </span>
      </Copyable>
      <p className="text-sm text-muted-foreground">
        {realtimeKey.allowedOrigins.length
          ? realtimeKey.allowedOrigins.join(", ")
          : "No browser origins"}
        {realtimeKey.allowNoOrigin ? " · servers and native apps" : ""}
      </p>
    </div>
  );
}

export function RealtimeKeys(props: { projectId: string }) {
  const { projectId } = props;
  const keysHook = useGetRealtimeKeys(projectId);
  const [editing, setEditing] = useState<IRealtimeKey | "new" | null>(null);
  const refresh = () => keysHook.mutate();

  return (
    <div className="flex flex-col w-full">
      <ComponentListHeader
        title="Signing keys"
        description="Public keys that verify the realtime tokens your server signs."
        button={
          <Button variant="outline" onClick={() => setEditing("new")}>
            Add key
            <PlusIcon className="w-4 h-4 ml-1" />
          </Button>
        }
      />
      <details className="mx-4 mb-2 rounded-md border px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">
          Creating and rotating keys
        </summary>
        <pre className="mt-3 overflow-x-auto rounded bg-muted p-3 text-xs">
          {kSignerSnippet}
        </pre>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>
            Add the new key. A project can have up to{" "}
            {kRealtimeLimits.maxKeysPerProject} keys.
          </li>
          <li>Sign new tokens with the new key&apos;s kid and private key.</li>
          <li>
            Once existing tokens have expired (at most 15 minutes), disable the
            old key. Connections still using it are closed.
          </li>
          <li>Delete the old key.</li>
        </ol>
      </details>
      <WrapLoader
        isLoading={keysHook.isLoading}
        error={keysHook.error}
        data={keysHook.data}
        render={(data) =>
          data.keys.length === 0 ? (
            <ComponentListMessage
              title="No keys"
              message="Add a public key so your server can sign realtime tokens."
            />
          ) : (
            <div className="flex flex-col w-full">
              {data.keys.map((key) => (
                <RealtimeKeyItem
                  key={key.id}
                  projectId={projectId}
                  realtimeKey={key}
                  onEdit={() => setEditing(key)}
                  onChanged={refresh}
                />
              ))}
            </div>
          )
        }
      />
      <RealtimeFormSheet
        isOpen={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing === "new" ? "Add signing key" : "Edit signing key"}
        description="Tokens name the key with its kid."
      >
        {editing !== null && (
          <RealtimeKeyForm
            key={editing === "new" ? "new" : editing.id}
            projectId={projectId}
            realtimeKey={editing === "new" ? undefined : editing}
            onSubmitComplete={() => {
              toast.success(editing === "new" ? "Key added" : "Key saved");
              setEditing(null);
              refresh();
            }}
          />
        )}
      </RealtimeFormSheet>
    </div>
  );
}
