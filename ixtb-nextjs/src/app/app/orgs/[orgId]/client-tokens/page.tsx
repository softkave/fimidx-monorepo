import { auth } from "@/auth";
import { ClientTokensPage } from "@/src/components/client-token/client-tokens-page";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { kAppConstants } from "fimidx-core/definitions/appConstants";
import { Metadata } from "next";
import { redirect } from "next/navigation";
import { JSX } from "react";

export const metadata: Metadata = {
  title: kAppConstants.name,
  description: kAppConstants.description,
};

type OrgClientTokensPageProps = {
  params: Promise<{
    orgId: string;
  }>;
};

export default async function Page(
  props: OrgClientTokensPageProps
): Promise<JSX.Element> {
  const { orgId } = await props.params;
  const session = await auth();
  if (!session) {
    return redirect(
      kClientPaths.withURL(
        kClientPaths.signinWithRedirect(
          kClientPaths.app.org.clientToken.index(orgId)
        )
      )
    );
  }

  return (
    <ClientTokensPage
      orgId={orgId}
      title="Org Client Tokens"
      description="Manage organization-wide client tokens across projects."
    />
  );
}
