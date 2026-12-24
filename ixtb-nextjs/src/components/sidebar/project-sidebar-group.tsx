"use client";

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
} from "@/src/components/ui/sidebar";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import {
  ActivityIcon,
  BellRingIcon,
  FileStackIcon,
  KeyIcon,
  LogsIcon,
  RadioIcon,
  WebhookIcon,
} from "lucide-react";
import { useMemo } from "react";
import { SidebarNavItems } from "./sidebar-nav-items";
import { ISidebarItem } from "./types";

function getItems(orgId: string, projectId: string) {
  const items: ISidebarItem[] = [
    {
      title: "Client Tokens",
      url: kClientPaths.app.org.project.clientToken.index(orgId, projectId),
      icon: KeyIcon,
    },
    {
      title: "Logs",
      url: kClientPaths.app.org.project.log.index(orgId, projectId),
      icon: LogsIcon,
    },
    {
      title: "Monitoring",
      url: kClientPaths.app.org.project.monitors.index(orgId, projectId),
      icon: ActivityIcon,
    },
    {
      title: "Alerts",
      url: kClientPaths.app.org.project.alerts.index(orgId, projectId),
      icon: BellRingIcon,
    },
    {
      title: "Callbacks",
      url: kClientPaths.app.org.project.callbacks.index(orgId, projectId),
      icon: WebhookIcon,
    },
    {
      title: "Realtime",
      url: kClientPaths.app.org.project.realtime.index(orgId, projectId),
      icon: RadioIcon,
    },
    {
      title: "Source Maps",
      url: kClientPaths.app.org.project.sourceMaps.index(orgId, projectId),
      icon: FileStackIcon,
    },
  ];

  return items;
}

export function ProjectSidebarGroup(props: {
  orgId: string;
  projectId: string;
  name: string;
}) {
  const items = useMemo(
    () => getItems(props.orgId, props.projectId),
    [props.orgId, props.projectId]
  );

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{props.name}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarNavItems items={items} />
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
