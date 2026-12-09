import { useEncodeClientTokenJWT } from "@/src/lib/clientApi/clientToken";
import { IClientToken } from "fimidx-core/definitions/clientToken";
import { kId0 } from "fimidx-core/definitions/system";
import { useCallback } from "react";
import { Copyable } from "../internal/copyable";
import { ObfuscateText } from "../internal/obfuscate-text";
import { Button } from "../ui/button";
import { ClientTokenItemMenu } from "./client-token-item-menu";
import { OrgPermissionSelector } from "./org-permission-selector";
import { PermissionSelector } from "./permission-selector";
export interface IClientTokenProps {
  clientToken: IClientToken;
}

export function ClientToken(props: IClientTokenProps) {
  const isOrgWide = props.clientToken.projectId === kId0;
  const encodeClientTokenJWT = useEncodeClientTokenJWT({
    clientTokenId: props.clientToken.id,
  });

  const handleEncodeClientTokenJWT = useCallback(async () => {
    const projectId = isOrgWide
      ? undefined
      : props.clientToken.meta?.projectId ?? props.clientToken.projectId;
    const groupId = props.clientToken.meta?.orgId ?? props.clientToken.groupId;
    if (!groupId || (!isOrgWide && !projectId)) return;
    await encodeClientTokenJWT.trigger({
      id: props.clientToken.id,
      ...(projectId ? { projectId } : {}),
      groupId,
    });
  }, [
    encodeClientTokenJWT,
    isOrgWide,
    props.clientToken.id,
    props.clientToken.projectId,
    props.clientToken.groupId,
    props.clientToken.meta?.projectId,
    props.clientToken.meta?.orgId,
  ]);

  const { data } = encodeClientTokenJWT;

  const orgId = props.clientToken.meta?.orgId ?? props.clientToken.groupId;
  const projectId = isOrgWide
    ? undefined
    : props.clientToken.meta?.projectId ?? props.clientToken.projectId;
  const groupId = props.clientToken.meta?.groupId ?? props.clientToken.groupId;

  if (!orgId || (!isOrgWide && !projectId)) {
    return null;
  }

  const permissions = props.clientToken.permissions ?? [];

  return (
    <div className="flex flex-col gap-4 p-4 pt-0">
      <div className="flex justify-between items-center gap-2">
        <div>
          <h1 className="text-2xl font-semibold break-all">
            {props.clientToken.name}
          </h1>
        </div>
        <ClientTokenItemMenu
          clientToken={props.clientToken}
          projectId={projectId}
        />
      </div>
      <div className="flex flex-col gap-4">
        {props.clientToken.description && (
          <p className="text-muted-foreground">
            {props.clientToken.description}
          </p>
        )}
        {!isOrgWide && projectId && (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-muted-foreground">
              Project ID
            </h3>
            <Copyable produceText={() => projectId}>
              <pre className="text-sm text-muted-foreground bg-muted p-2 rounded-md whitespace-pre-wrap break-all">
                <code>{projectId}</code>
              </pre>
            </Copyable>
          </div>
        )}
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-muted-foreground">
            Group ID
          </h3>
          <Copyable produceText={() => groupId}>
            <pre className="text-sm text-muted-foreground bg-muted p-2 rounded-md whitespace-pre-wrap break-all">
              <code>{groupId}</code>
            </pre>
          </Copyable>
        </div>
        {isOrgWide ? (
          <OrgPermissionSelector
            orgId={orgId}
            value={permissions}
            readonly
          />
        ) : (
          permissions.length > 0 &&
          projectId && (
            <PermissionSelector
              value={permissions}
              targetId={projectId}
              readonly
            />
          )
        )}
        <div className="flex flex-col gap-4">
          <div className="flex justify-between items-center gap-2">
            <h3 className="text-md font-medium">Encode Token</h3>
            <Button
              onClick={handleEncodeClientTokenJWT}
              disabled={encodeClientTokenJWT.isMutating}
              variant="outline"
              type="button"
            >
              {encodeClientTokenJWT.isMutating ? "Encoding..." : "Encode"}
            </Button>
          </div>
          {data?.token && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-medium text-muted-foreground">
                JWT Token
              </h3>
              <ObfuscateText
                text={data.token}
                canCopy
                render={() => (
                  <pre className="text-sm text-muted-foreground bg-muted p-2 rounded-md whitespace-pre-wrap break-all">
                    <code>{data.token}</code>
                  </pre>
                )}
              />
            </div>
          )}
          {data?.refreshToken && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-medium text-muted-foreground">
                Refresh Token
              </h3>
              <ObfuscateText
                text={data.refreshToken}
                canCopy
                render={() => (
                  <pre className="text-sm text-muted-foreground bg-muted p-2 rounded-md whitespace-pre-wrap break-all">
                    <code>{data.refreshToken}</code>
                  </pre>
                )}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
