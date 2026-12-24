import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { redirect } from "next/navigation";

export default async function Page(props: {
  params: Promise<{ orgId: string; projectId: string }>;
}) {
  const { orgId, projectId } = await props.params;
  redirect(kClientPaths.app.org.project.realtime.keys(orgId, projectId));
}
