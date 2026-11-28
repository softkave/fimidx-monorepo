"use client";

import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { ICallback } from "fimidx-core/definitions/callback";
import Link from "next/link";
import { ComponentListItemSkeleton } from "../internal/component-list/component-list-item-skeleton.tsx";
import { ComponentListItem } from "../internal/component-list/component-list-item.tsx";
import { Badge } from "../ui/badge.tsx";
import { CallbackItemMenu } from "./callback-item-menu.tsx";

export interface ICallbackItemProps {
  item: ICallback;
  orgId: string;
}

export function CallbackItem(props: ICallbackItemProps) {
  const { item, orgId } = props;
  const projectId = item.projectId;

  return (
    <ComponentListItem
      button={
        <CallbackItemMenu
          callback={item}
          orgId={orgId}
          projectId={projectId}
        />
      }
    >
      <Link
        href={kClientPaths.app.org.project.callbacks.single(
          orgId,
          projectId,
          item.id
        )}
        className="flex-1"
      >
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">{item.name}</h3>
          {item.description ? (
            <p className="text-muted-foreground text-sm">{item.description}</p>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            <Badge variant="outline">{item.method}</Badge>
            <Badge variant="secondary" className="max-w-[14rem] truncate">
              {item.url}
            </Badge>
            {item.timeout ? (
              <Badge variant="outline">One-shot</Badge>
            ) : item.intervalMs ? (
              <Badge variant="outline">Interval</Badge>
            ) : null}
            <Badge variant="outline">
              {item.executionCount ?? 0} runs
            </Badge>
          </div>
        </div>
      </Link>
    </ComponentListItem>
  );
}

export function CallbackItemSkeleton(props: { className?: string }) {
  return <ComponentListItemSkeleton className={props.className} />;
}
