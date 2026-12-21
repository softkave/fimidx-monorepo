import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { cn } from "@/src/lib/utils";
import Link from "next/link";
import { ProjectPage } from "../internal/project-page";
import { RealtimeKeys } from "./realtime-keys";
import { RealtimeRules } from "./realtime-rules";

export type RealtimeSection = "keys" | "rules";

const kSections: { section: RealtimeSection; label: string }[] = [
  { section: "keys", label: "Keys" },
  { section: "rules", label: "Rules" },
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
      <div className="flex flex-col max-w-lg mx-auto">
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
        {section === "keys" ? (
          <RealtimeKeys projectId={projectId} />
        ) : (
          <RealtimeRules projectId={projectId} />
        )}
      </div>
    </ProjectPage>
  );
}
