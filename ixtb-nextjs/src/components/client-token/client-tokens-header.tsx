"use client";

import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { kId0 } from "fimidx-core/definitions/system";
import { PlusIcon } from "lucide-react";
import { useRouter } from "@/src/lib/clientHooks/useRouter";
import { useState } from "react";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { Button } from "../ui/button";
import { ClientTokenFormSheet } from "./client-token-form-sheet";

export function ClientTokensHeader(props: {
  className?: string;
  orgId: string;
  projectId?: string;
  title?: string;
  description?: string;
}) {
  const [openForm, setOpenForm] = useState(false);
  const router = useRouter();

  return (
    <>
      <ClientTokenFormSheet
        isOpen={openForm}
        onOpenChange={setOpenForm}
        onSubmitComplete={(clientToken) => {
          if (!clientToken) {
            return;
          }

          const isOrgWide = clientToken.projectId === kId0;
          const orgId = clientToken.meta?.orgId ?? clientToken.groupId;
          const projectId = isOrgWide ? undefined : clientToken.meta?.projectId;

          if (!orgId || (!isOrgWide && !projectId)) {
            return;
          }

          router.push(
            isOrgWide
              ? kClientPaths.app.org.clientToken.single(orgId, clientToken.id)
              : kClientPaths.app.org.project.clientToken.single(
                  orgId,
                  projectId!,
                  clientToken.id
                )
          );
        }}
        orgId={props.orgId}
        projectId={props.projectId}
      />
      <ComponentListHeader
        title={props.title ?? "Client Tokens"}
        description={props.description ?? "Manage your client tokens."}
        button={
          <Button onClick={() => setOpenForm(true)} variant="outline">
            Create
            <PlusIcon className="w-4 h-4 ml-1" />
          </Button>
        }
        className={props.className}
      />
    </>
  );
}
