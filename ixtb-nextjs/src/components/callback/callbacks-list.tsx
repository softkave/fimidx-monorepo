import { ICallback } from "fimidx-core/definitions/callback";
import { ComponentListMessage } from "../internal/component-list/component-list-message.tsx";
import { ComponentList } from "../internal/component-list/component-list.tsx";
import { CallbackItem, CallbackItemSkeleton } from "./callback-item.tsx";

export interface ICallbacksListProps {
  callbacks: ICallback[];
  orgId: string;
  emptyTitle?: string;
  emptyMessage?: string;
}

export function CallbackItemEmpty(props: {
  title?: string;
  message?: string;
}) {
  return (
    <ComponentListMessage
      title={props.title ?? "No callbacks found"}
      message={props.message ?? "Create a callback to get started"}
    />
  );
}

export function CallbacksList(props: ICallbacksListProps) {
  if (props.callbacks.length === 0) {
    return (
      <CallbackItemEmpty
        title={props.emptyTitle}
        message={props.emptyMessage}
      />
    );
  }

  return (
    <ComponentList
      count={props.callbacks.length}
      renderItem={(index) => (
        <CallbackItem
          key={props.callbacks[index].id}
          item={props.callbacks[index]}
          orgId={props.orgId}
        />
      )}
    />
  );
}

export function CallbacksListSkeleton() {
  return (
    <ComponentList
      count={3}
      renderItem={(index) => <CallbackItemSkeleton key={index} />}
    />
  );
}
