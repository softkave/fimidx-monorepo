import { auth } from "@/auth";
import {
  RealtimePage,
  type RealtimeSection,
} from "@/src/components/realtime/realtime-page";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { kAppConstants } from "fimidx-core/definitions/appConstants";
import { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { JSX } from "react";

export const metadata: Metadata = {
  title: kAppConstants.name,
  description: kAppConstants.description,
};

const kSections: readonly string[] = ["keys", "rules", "rooms", "usage"];

type RealtimeRoutePageProps = {
  params: Promise<{
    orgId: string;
    projectId: string;
    section: string;
  }>;
};

export default async function Page(
  props: RealtimeRoutePageProps,
): Promise<JSX.Element> {
  const { orgId, projectId, section } = await props.params;
  if (!kSections.includes(section)) {
    notFound();
  }

  const session = await auth();
  if (!session) {
    return redirect(
      kClientPaths.withURL(
        kClientPaths.signinWithRedirect(
          kClientPaths.app.org.project.realtime.index(orgId, projectId),
        ),
      ),
    );
  }

  return (
    <RealtimePage
      orgId={orgId}
      projectId={projectId}
      section={section as RealtimeSection}
    />
  );
}
