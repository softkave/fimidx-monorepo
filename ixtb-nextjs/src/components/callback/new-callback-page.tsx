"use client";

import { cn } from "@/src/lib/utils";
import { ProjectPage } from "../internal/project-page";
import { ComponentListHeader } from "../internal/component-list/component-list-header";
import { ProjectContainer } from "../project/project-container";
import { ProjectUpdateState } from "../project/project-update-state";
import { CallbackForm } from "./callback-form";

export function NewCallbackPage(props: {
  orgId: string;
  projectId: string;
  className?: string;
}) {
  return (
    <ProjectPage>
      <ProjectContainer
        projectId={props.projectId}
        orgId={props.orgId}
        render={({ project }) => (
          <div
            className={cn("flex flex-col max-w-lg mx-auto", props.className)}
          >
            <ProjectUpdateState project={project} />
            <ComponentListHeader
              title="New Callback"
              description="Schedule an HTTP request to your endpoint."
            />
            <div className="px-4 pb-8">
              <CallbackForm
                orgId={props.orgId}
                projectId={props.projectId}
              />
            </div>
          </div>
        )}
      />
    </ProjectPage>
  );
}
