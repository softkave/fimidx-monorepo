import { auth } from "@/auth";
import { ClientTokenPage } from "@/src/components/client-token/client-token-page";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { kAppConstants } from "fimidx-core/definitions/appConstants";
import { Metadata } from "next";
import { redirect } from "next/navigation";
import { JSX } from "react";

export const metadata: Metadata = {
  title: kAppConstants.name,
  description: kAppConstants.description,
};

type OrgClientTokenIdPageProps = {
  params: Promise<{
    orgId: string;
    clientTokenId: string;
  }>;
};

export default async function Page(
  props: OrgClientTokenIdPageProps
): Promise<JSX.Element> {
  const { orgId, clientTokenId } = await props.params;
  const session = await auth();
  if (!session) {
    return redirect(
      kClientPaths.withURL(
        kClientPaths.signinWithRedirect(
          kClientPaths.app.org.clientToken.single(orgId, clientTokenId)
        )
      )
    );
  }

  return <ClientTokenPage clientTokenId={clientTokenId} orgId={orgId} />;
}
