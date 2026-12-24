import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { cn } from "@/src/lib/utils";
import Link from "next/link";
import { ProjectPage } from "../internal/project-page";
import { RealtimeKeys } from "./realtime-keys";
import { RealtimeRooms } from "./realtime-rooms";
import { RealtimeRules } from "./realtime-rules";
import { RealtimeUsage } from "./realtime-usage";

export type RealtimeSection = "keys" | "rules" | "rooms" | "usage";

const kSections: { section: RealtimeSection; label: string }[] = [
  { section: "keys", label: "Keys" },
  { section: "rules", label: "Rules" },
  { section: "rooms", label: "Rooms" },
  { section: "usage", label: "Usage" },
];

export function RealtimePage(props: {
  orgId: string;
  projectId: string;
  section: RealtimeSection;
}) {
  const { orgId, projectId, section } = props;
  const paths = kClientPaths.app.org.project.realtime;

  return (
    <ProjectPage>
      <div
        className={cn(
          "flex flex-col mx-auto w-full",
          section === "rooms" || section === "usage" ? "max-w-3xl" : "max-w-lg",
        )}
      >
        <nav className="flex gap-1 px-4 pt-4" aria-label="Realtime settings">
          {kSections.map((item) => (
            <Link
              key={item.section}
              href={paths[item.section](orgId, projectId)}
              aria-current={item.section === section ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm",
                item.section === section
                  ? "bg-muted font-medium"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        {section === "keys" && <RealtimeKeys projectId={projectId} />}
        {section === "rules" && <RealtimeRules projectId={projectId} />}
        {section === "rooms" && <RealtimeRooms projectId={projectId} />}
        {section === "usage" && <RealtimeUsage projectId={projectId} />}
      </div>
    </ProjectPage>
  );
}
