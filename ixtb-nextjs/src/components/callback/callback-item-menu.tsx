"use client";

import { kApiCallbackKeys } from "@/src/lib/clientApi/apikeys";
import { deleteCallbacks } from "@/src/lib/clientApi/callback";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { useRouter } from "@/src/lib/clientHooks/useRouter";
import { cn } from "@/src/lib/utils";
import { ICallback } from "fimidx-core/definitions/callback";
import { isString } from "lodash-es";
import { Ellipsis, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { mutate } from "swr";
import { useDeleteResourceDialog } from "../internal/delete-resource-dialog";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

export interface ICallbackItemMenuProps {
  callback: ICallback;
  orgId: string;
  projectId: string;
  onDeleting?: () => void;
  onDeleted?: () => void;
  routeAfterDelete?: string | boolean;
}

export function CallbackItemMenu(props: ICallbackItemMenuProps) {
  const {
    callback,
    orgId,
    projectId,
    onDeleting,
    onDeleted,
    routeAfterDelete = true,
  } = props;
  const router = useRouter();
  const [isMutating, setIsMutating] = useState(false);

  const handleDelete = async () => {
    onDeleting?.();
    setIsMutating(true);
    try {
      await deleteCallbacks({
        query: {
          projectId,
          id: { eq: callback.id },
        },
      });
      await mutate(
        (key) =>
          Array.isArray(key) &&
          typeof key[0] === "string" &&
          key[0].startsWith(kApiCallbackKeys.getCallbacks()),
        undefined,
        { revalidate: true }
      );
      toast.success("Callback deleted");
      onDeleted?.();
      if (routeAfterDelete) {
        router.push(
          isString(routeAfterDelete)
            ? routeAfterDelete
            : kClientPaths.app.org.project.callbacks.index(orgId, projectId)
        );
      }
    } catch {
      // handleResponse already toasts errors
    } finally {
      setIsMutating(false);
    }
  };

  const deleteDialog = useDeleteResourceDialog({
    title: "Delete Callback",
    description: "Are you sure you want to delete this callback?",
    onConfirm: handleDelete,
  });

  return (
    <>
      {deleteDialog.DeleteResourceDialog()}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon"
              disabled={isMutating}
              className={cn(isMutating && "animate-pulse")}
            >
              {isMutating ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Ellipsis className="w-4 h-4" />
              )}
            </Button>
          }
        />
        <DropdownMenuContent>
          <DropdownMenuItem
            onClick={() =>
              router.push(
                kClientPaths.app.org.project.callbacks.edit(
                  orgId,
                  projectId,
                  callback.id
                )
              )
            }
          >
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem onClick={deleteDialog.trigger}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
