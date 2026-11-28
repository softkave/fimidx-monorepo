import { auth } from "@/auth";
import { isCallbackTab } from "@/src/components/callback/callback-tabs";
import { CallbackPage } from "@/src/components/callback/callback-page";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { kAppConstants } from "fimidx-core/definitions/appConstants";
import { Metadata } from "next";
import { redirect } from "next/navigation";
import { JSX } from "react";

export const metadata: Metadata = {
  title: kAppConstants.name,
  description: kAppConstants.description,
};

type CallbackTabPageProps = {
  params: Promise<{
    orgId: string;
    projectId: string;
    callbackId: string;
    tab: string;
  }>;
};

export default async function Page(
  props: CallbackTabPageProps
): Promise<JSX.Element> {
  const { orgId, projectId, callbackId, tab } = await props.params;
  const session = await auth();
  if (!session) {
    return redirect(
      kClientPaths.withURL(
        kClientPaths.signinWithRedirect(
          kClientPaths.app.org.project.callbacks.tab(
            orgId,
            projectId,
            callbackId,
            tab
          )
        )
      )
    );
  }

  if (!isCallbackTab(tab)) {
    return redirect(
      kClientPaths.app.org.project.callbacks.details(
        orgId,
        projectId,
        callbackId
      )
    );
  }

  return (
    <CallbackPage
      projectId={projectId}
      callbackId={callbackId}
      orgId={orgId}
      tab={tab}
    />
  );
}
