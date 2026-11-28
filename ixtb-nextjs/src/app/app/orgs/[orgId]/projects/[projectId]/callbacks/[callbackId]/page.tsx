import { auth } from "@/auth";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { kAppConstants } from "fimidx-core/definitions/appConstants";
import { Metadata } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: kAppConstants.name,
  description: kAppConstants.description,
};

type CallbackIdPageProps = {
  params: Promise<{
    orgId: string;
    projectId: string;
    callbackId: string;
  }>;
};

export default async function Page(props: CallbackIdPageProps) {
  const { orgId, projectId, callbackId } = await props.params;
  const session = await auth();
  const detailsPath = kClientPaths.app.org.project.callbacks.details(
    orgId,
    projectId,
    callbackId
  );

  if (!session) {
    return redirect(
      kClientPaths.withURL(kClientPaths.signinWithRedirect(detailsPath))
    );
  }

  return redirect(detailsPath);
}
