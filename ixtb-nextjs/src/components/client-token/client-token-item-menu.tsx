"use client";

import { useDeleteClientTokens } from "@/src/lib/clientApi/clientToken";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { cn } from "@/src/lib/utils";
import { IClientToken } from "fimidx-core/definitions/clientToken";
import { kId0 } from "fimidx-core/definitions/system";
import { isString } from "lodash-es";
import { Ellipsis, Loader2 } from "lucide-react";
import { useRouter } from "@/src/lib/clientHooks/useRouter";
import { useState } from "react";
import { toast } from "sonner";
import { useDeleteResourceDialog } from "../internal/delete-resource-dialog";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { ClientTokenFormSheet } from "./client-token-form-sheet";

export interface IClientTokenItemMenuProps {
  clientToken: IClientToken;
  onDeleting?: () => void;
  onDeleted?: () => void;
  routeAfterDelete?: string | boolean;
  projectId?: string;
}

export function ClientTokenItemMenu(props: IClientTokenItemMenuProps) {
  const {
    clientToken,
    onDeleting,
    onDeleted,
    routeAfterDelete = true,
    projectId,
  } = props;

  const isOrgWide = clientToken.projectId === kId0;
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const deleteClientTokenHook = useDeleteClientTokens({
    onSuccess: () => {
      toast.success("ClientToken deleted");
      onDeleted?.();
      if (routeAfterDelete) {
        const orgId = clientToken.meta?.orgId ?? clientToken.groupId;
        const tokenProjectId = isOrgWide
          ? undefined
          : clientToken.meta?.projectId;

        if (!orgId || (!isOrgWide && !tokenProjectId)) {
          return;
        }

        router.push(
          isString(routeAfterDelete)
            ? routeAfterDelete
            : isOrgWide
              ? kClientPaths.app.org.clientToken.index(orgId)
              : kClientPaths.app.org.project.clientToken.index(
                  orgId,
                  tokenProjectId!
                )
        );
      }
    },
  });

  const handleDelete = () => {
    onDeleting?.();
    deleteClientTokenHook.trigger({
      query: {
        ...(isOrgWide ? {} : { projectId }),
        groupId: clientToken.groupId,
        id: {
          eq: clientToken.id,
        },
      },
    });
  };

  const deleteClientTokenDialog = useDeleteResourceDialog({
    title: "Delete ClientToken",
    description: "Are you sure you want to delete this clientToken?",
    onConfirm: handleDelete,
  });

  const isMutating = deleteClientTokenHook.isMutating;

  return (
    <>
      {deleteClientTokenDialog.DeleteResourceDialog()}
      <ClientTokenFormSheet
        clientToken={clientToken}
        orgId={clientToken.groupId}
        projectId={projectId}
        onOpenChange={setIsEditing}
        isOpen={isEditing}
      />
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
          <DropdownMenuItem onClick={() => setIsEditing(true)}>
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem onClick={deleteClientTokenDialog.trigger}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
