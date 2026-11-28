"use client";

import { cn } from "@/src/lib/utils";
import { ProjectPage } from "../internal/project-page";
import { ProjectContainer } from "../project/project-container";
import { ProjectUpdateState } from "../project/project-update-state";
import { CallbackContainer } from "./callback-container";
import type { CallbackTab } from "./callback-tabs";

export interface ICallbackPageProps {
  callbackId: string;
  projectId: string;
  orgId: string;
  tab: CallbackTab;
  className?: string;
}

export function CallbackPage(props: ICallbackPageProps) {
  return (
    <ProjectPage>
      <ProjectContainer
        projectId={props.projectId}
        orgId={props.orgId}
        render={({ project }) => (
          <div className={cn("flex flex-col max-w-lg mx-auto", props.className)}>
            <ProjectUpdateState project={project} />
            <CallbackContainer
              projectId={props.projectId}
              callbackId={props.callbackId}
              orgId={props.orgId}
              tab={props.tab}
            />
          </div>
        )}
      />
    </ProjectPage>
  );
}
