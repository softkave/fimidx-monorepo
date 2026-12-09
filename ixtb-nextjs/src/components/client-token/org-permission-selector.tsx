"use client";

import { useGetProjects } from "@/src/lib/clientApi/project";
import { cn } from "@/src/lib/utils";
import type { IPermissionAtom } from "fimidx-core/definitions/permission";
import { useEffect, useMemo, useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../ui/accordion";
import { Badge } from "../ui/badge";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { PermissionSelector } from "./permission-selector";

export interface OrgPermissionSelectorProps {
  orgId: string;
  value: IPermissionAtom[];
  onChange?: (value: IPermissionAtom[]) => void;
  readonly?: boolean;
  className?: string;
}

export function OrgPermissionSelector({
  orgId,
  value,
  onChange,
  readonly = false,
  className,
}: OrgPermissionSelectorProps) {
  const hasOrgWidePermissions = useMemo(
    () => value.some((p) => p.target === orgId),
    [value, orgId]
  );

  const [grantAllProjects, setGrantAllProjects] = useState<boolean>(
    hasOrgWidePermissions
  );

  useEffect(() => {
    if (readonly) {
      setGrantAllProjects(hasOrgWidePermissions);
    }
  }, [readonly, hasOrgWidePermissions]);

  const projectsHook = useGetProjects({
    page: 1,
    limit: 100,
    query: {
      orgId,
    },
  });

  const projects = projectsHook.data?.projects ?? [];

  const handleToggleAllProjects = (checked: boolean) => {
    if (readonly) return;
    setGrantAllProjects(checked);
    if (!onChange) return;
    if (checked) {
      onChange(value.filter((p) => p.target === orgId));
    } else {
      onChange(value.filter((p) => p.target !== orgId));
    }
  };

  return (
    <div className={cn("space-y-4", className)}>
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <div className="space-y-0.5">
          <Label
            htmlFor={`grant-all-projects-${orgId}`}
            className="text-sm font-medium cursor-pointer"
          >
            Grant access to all projects
          </Label>
          <p className="text-xs text-muted-foreground">
            {grantAllProjects
              ? "Selected permissions apply to all current and future projects in this organization."
              : "Configure permissions individually for each project."}
          </p>
        </div>
        <Switch
          id={`grant-all-projects-${orgId}`}
          checked={grantAllProjects}
          onCheckedChange={handleToggleAllProjects}
          disabled={readonly}
        />
      </div>

      {grantAllProjects ? (
        <PermissionSelector
          value={value}
          onChange={onChange}
          targetId={orgId}
          readonly={readonly}
        />
      ) : (
        <div className="space-y-2">
          <div className="text-sm font-medium text-muted-foreground">
            Project Permissions
          </div>
          {projectsHook.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : projects.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No projects found in this organization.
            </p>
          ) : (
            <Accordion multiple className="rounded-lg border px-3">
              {projects.map((project) => {
                const count = value.filter(
                  (p) => p.target === project.id
                ).length;
                return (
                  <AccordionItem key={project.id} value={project.id}>
                    <AccordionTrigger className="items-center">
                      <span className="flex items-center gap-2">
                        <span>{project.name}</span>
                        {count > 0 && (
                          <Badge variant="secondary" className="text-xs">
                            {count}
                          </Badge>
                        )}
                      </span>
                    </AccordionTrigger>
                    <AccordionContent>
                      <PermissionSelector
                        value={value}
                        onChange={onChange}
                        targetId={project.id}
                        readonly={readonly}
                        className="pt-1 pb-2"
                      />
                    </AccordionContent>
                  </AccordionItem>
                );
              })}
            </Accordion>
          )}
        </div>
      )}
    </div>
  );
}
