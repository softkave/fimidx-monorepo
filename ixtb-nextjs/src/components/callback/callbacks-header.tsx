"use client";

import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { Button } from "../ui/button";

export function CallbacksHeader(props: {
  className?: string;
  orgId: string;
  projectId: string;
}) {
  return (
    <ComponentListHeader
      title="Callbacks"
      description="Schedule HTTP callbacks to your endpoints once or on an interval."
      button={
        <Button
          variant="outline"
          render={
            <Link
              href={kClientPaths.app.org.project.callbacks.new(
                props.orgId,
                props.projectId
              )}
            />
          }
        >
          Create
          <PlusIcon className="w-4 h-4 ml-1" />
        </Button>
      }
      className={props.className}
    />
  );
}
