"use client";

import {
  deleteRealtimeRule,
  useGetRealtimeRules,
} from "@/src/lib/clientApi/realtime";
import { useMutationHandler } from "@/src/lib/clientApi/utils";
import type { IRealtimeRule } from "fimidx-core/definitions/realtime";
import { Ellipsis, PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { ComponentListMessage } from "../internal/component-list/component-list-message";
import { useDeleteResourceDialog } from "../internal/delete-resource-dialog";
import { WrapLoader } from "../internal/wrap-loader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { RealtimeFormSheet } from "./realtime-form-sheet";
import { RealtimeRuleForm } from "./realtime-rule-form";

function ruleSummary(rule: IRealtimeRule) {
  const parts = [
    rule.clientPublish ? "clients publish" : "server publishes",
    `${rule.publishRatePerSec}/s`,
    `${Math.round(rule.maxPayloadBytes / 1024)} KiB max`,
  ];
  if (rule.history) {
    parts.push(
      `history ${rule.history.maxLength} msgs / ${rule.history.retentionSec}s`,
    );
  }
  if (rule.maxMembers !== null) parts.push(`max ${rule.maxMembers} members`);
  if (rule.allowedOrigins) parts.push(`${rule.allowedOrigins.length} origins`);
  return parts.join(" · ");
}

function RealtimeRuleItem(props: {
  projectId: string;
  rule: IRealtimeRule;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { projectId, rule, onEdit, onChanged } = props;
  const remove = useMutationHandler(deleteRealtimeRule, {
    onSuccess: () => {
      toast.success("Rule deleted");
      onChanged();
    },
  });
  const deleteDialog = useDeleteResourceDialog({
    title: "Delete rule",
    description: `Clients can no longer join rooms matching ${rule.pattern} unless another rule matches them.`,
    onConfirm: () =>
      remove({ projectId, ruleId: rule.id }).catch(() => undefined),
  });

  return (
    <div className="flex flex-col gap-1 border-b px-4 py-3">
      {deleteDialog.DeleteResourceDialog()}
      <div className="flex items-center gap-2">
        <code className="font-mono font-medium flex-1 truncate">
          {rule.pattern}
        </code>
        {rule.presence && <Badge variant="secondary">presence</Badge>}
        {rule.yjsMode !== "none" && (
          <Badge variant="secondary">yjs {rule.yjsMode}</Badge>
        )}
        {rule.broadcastOnly && <Badge variant="outline">broadcast</Badge>}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="icon" aria-label="Rule actions">
                <Ellipsis className="w-4 h-4" />
              </Button>
            }
          />
          <DropdownMenuContent>
            <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem>
            <DropdownMenuItem onClick={deleteDialog.trigger}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p className="text-sm text-muted-foreground">{ruleSummary(rule)}</p>
    </div>
  );
}

export function RealtimeRules(props: { projectId: string }) {
  const { projectId } = props;
  const rulesHook = useGetRealtimeRules(projectId);
  const [editing, setEditing] = useState<IRealtimeRule | "new" | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const refresh = () => rulesHook.mutate();

  return (
    <div className="flex flex-col w-full">
      <ComponentListHeader
        title="Room rules"
        description="Clients can only join rooms that match a rule. Changes apply to connected clients within seconds."
        button={
          <Button variant="outline" onClick={() => setEditing("new")}>
            Add rule
            <PlusIcon className="w-4 h-4 ml-1" />
          </Button>
        }
      />
      <WrapLoader
        isLoading={rulesHook.isLoading}
        error={rulesHook.error}
        data={rulesHook.data}
        render={(data) =>
          data.rules.length === 0 ? (
            <ComponentListMessage
              title="No rules"
              message="Add a rule such as doc:* to let clients join matching rooms."
            />
          ) : (
            <div className="flex flex-col w-full">
              {data.rules.map((rule) => (
                <RealtimeRuleItem
                  key={rule.id}
                  projectId={projectId}
                  rule={rule}
                  onEdit={() => setEditing(rule)}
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
        title={editing === "new" ? "Add room rule" : "Edit room rule"}
        description="Settings for every room matching the pattern."
      >
        {editing !== null && (
          <RealtimeRuleForm
            key={editing === "new" ? "new" : editing.id}
            projectId={projectId}
            rule={editing === "new" ? undefined : editing}
            onSubmitComplete={(saved) => {
              toast.success(editing === "new" ? "Rule added" : "Rule saved");
              // Only a new or rotated secret comes back; it can't be read again.
              if (saved.webhookSecret) setSecret(saved.webhookSecret);
              setEditing(null);
              refresh();
            }}
          />
        )}
      </RealtimeFormSheet>
      <Dialog open={secret !== null} onOpenChange={(open) => !open && setSecret(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Webhook signing secret</DialogTitle>
            <DialogDescription>
              Copy it now; it won&apos;t be shown again. Use it to verify the
              x-fimidx-signature header on each delivery.
            </DialogDescription>
          </DialogHeader>
          <code className="block break-all rounded-md border p-3 text-sm">
            {secret}
          </code>
        </DialogContent>
      </Dialog>
    </div>
  );
}
