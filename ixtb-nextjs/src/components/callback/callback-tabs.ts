export const kCallbackTabs = {
  details: "details",
  executions: "executions",
  edit: "edit",
} as const;

export type CallbackTab = (typeof kCallbackTabs)[keyof typeof kCallbackTabs];

const kCallbackTabValues = new Set<string>(Object.values(kCallbackTabs));

export function isCallbackTab(value: string): value is CallbackTab {
  return kCallbackTabValues.has(value);
}
