import { cn } from "@/src/lib/utils.ts";
import { ProjectPage } from "../internal/project-page.tsx";
import { CallbacksListContainer } from "./callbacks-container.tsx";
import { CallbacksHeader } from "./callbacks-header.tsx";

export function CallbacksPage(props: {
  projectId: string;
  orgId: string;
  className?: string;
  withProjectWrapper?: boolean;
}) {
  const { withProjectWrapper = true } = props;
  const contentNode = (
    <div className={cn("flex flex-col max-w-lg mx-auto", props.className)}>
      <CallbacksHeader projectId={props.projectId} orgId={props.orgId} />
      <CallbacksListContainer
        projectId={props.projectId}
        orgId={props.orgId}
        showNoCallbacksMessage={false}
      />
    </div>
  );

  if (withProjectWrapper) {
    return <ProjectPage>{contentNode}</ProjectPage>;
  }

  return contentNode;
}
