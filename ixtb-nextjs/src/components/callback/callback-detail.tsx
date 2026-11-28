"use client";

import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { useRouter } from "@/src/lib/clientHooks/useRouter";
import { ICallback } from "fimidx-core/definitions/callback";
import { useCallback } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { CallbackDetailsSummary } from "./callback-details-summary";
import { CallbackExecutionsList } from "./callback-executions-list";
import { CallbackForm } from "./callback-form";
import { CallbackItemMenu } from "./callback-item-menu";
import { kCallbackTabs, type CallbackTab } from "./callback-tabs";

export interface ICallbackDetailProps {
  callback: ICallback;
  orgId: string;
  projectId: string;
  tab: CallbackTab;
}

export function CallbackDetail(props: ICallbackDetailProps) {
  const { callback, orgId, projectId, tab } = props;
  const router = useRouter();

  const pathForTab = useCallback(
    (nextTab: CallbackTab) =>
      kClientPaths.app.org.project.callbacks.tab(
        orgId,
        projectId,
        callback.id,
        nextTab
      ),
    [callback.id, orgId, projectId]
  );

  const handleTabChange = useCallback(
    (value: string) => {
      router.push(pathForTab(value as CallbackTab));
    },
    [pathForTab, router]
  );

  const handleEditComplete = useCallback(() => {
    router.push(pathForTab(kCallbackTabs.details));
  }, [pathForTab, router]);

  return (
    <div className="flex flex-col gap-6 p-4 pt-0">
      <div className="flex justify-between items-start gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold break-all">{callback.name}</h1>
          {callback.description ? (
            <p className="text-muted-foreground mt-1">{callback.description}</p>
          ) : null}
        </div>
        <CallbackItemMenu
          callback={callback}
          orgId={orgId}
          projectId={projectId}
        />
      </div>

      <Tabs value={tab} onValueChange={handleTabChange} className="w-full">
        <TabsList className="w-full flex-wrap h-auto justify-start">
          <TabsTrigger value={kCallbackTabs.details}>Details</TabsTrigger>
          <TabsTrigger value={kCallbackTabs.executions}>Executions</TabsTrigger>
          <TabsTrigger value={kCallbackTabs.edit}>Edit</TabsTrigger>
        </TabsList>

        <TabsContent value={kCallbackTabs.details} className="pt-4">
          <CallbackDetailsSummary callback={callback} />
        </TabsContent>

        <TabsContent value={kCallbackTabs.executions} className="pt-4">
          <CallbackExecutionsList callbackId={callback.id} />
        </TabsContent>

        <TabsContent value={kCallbackTabs.edit} className="pt-4">
          <CallbackForm
            key={`${callback.id}-${String(callback.updatedAt)}`}
            orgId={orgId}
            projectId={projectId}
            callback={callback}
            onSubmitComplete={handleEditComplete}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
