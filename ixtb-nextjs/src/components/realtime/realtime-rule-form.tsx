"use client";

import {
  addRealtimeRule,
  updateRealtimeRule,
} from "@/src/lib/clientApi/realtime";
import { useMutationHandler } from "@/src/lib/clientApi/utils";
import type { IRealtimeRule } from "fimidx-core/definitions/realtime";
import { useCallback } from "react";
import { type FieldPath, useForm } from "react-hook-form";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "../ui/form";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  emptyRealtimeRuleForm,
  kRealtimeWebhookEvents,
  realtimeRuleToForm,
  type RealtimeRuleFormValues,
  toAddRealtimeRuleArgs,
  toUpdateRealtimeRuleArgs,
} from "./realtimeFormValues";

type Values = RealtimeRuleFormValues;

const kYjsModes = [
  { value: "none", label: "None" },
  { value: "relay", label: "Relay (forward y-websocket messages)" },
  { value: "authority", label: "Authority (your worker acks first)" },
] as const;

export function RealtimeRuleForm(props: {
  projectId: string;
  rule?: IRealtimeRule;
  onSubmitComplete: (rule: IRealtimeRule) => void;
}) {
  const { projectId, rule, onSubmitComplete } = props;
  const form = useForm<Values>({
    defaultValues: rule ? realtimeRuleToForm(rule) : emptyRealtimeRuleForm(),
  });
  const historyEnabled = form.watch("historyEnabled");
  const hasWebhookUrl = form.watch("webhookUrl").trim() !== "";
  const add = useMutationHandler(addRealtimeRule);
  const update = useMutationHandler(updateRealtimeRule);

  const onSubmit = useCallback(
    async (values: Values) => {
      const result = rule
        ? toUpdateRealtimeRuleArgs(projectId, rule, values)
        : toAddRealtimeRuleArgs(projectId, values);
      if (result.errors) {
        for (const [field, message] of Object.entries(result.errors)) {
          form.setError(field as FieldPath<Values>, { message });
        }
        return;
      }

      try {
        const { rule: saved } = rule
          ? await update(result.args as Parameters<typeof update>[0])
          : await add(result.args as Parameters<typeof add>[0]);
        onSubmitComplete(saved);
      } catch {
        // useMutationHandler shows the error, e.g. an overlapping pattern
      }
    },
    [add, update, form, onSubmitComplete, projectId, rule],
  );

  const textField = (
    name: FieldPath<Values>,
    label: string,
    description?: string,
    inputProps: React.ComponentProps<typeof Input> = {},
  ) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input {...inputProps} {...field} value={field.value as string} />
          </FormControl>
          {description && <FormDescription>{description}</FormDescription>}
          <FormMessage />
        </FormItem>
      )}
    />
  );

  const switchField = (
    name: FieldPath<Values>,
    label: string,
    description: string,
  ) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className="flex flex-row items-center justify-between rounded-md border p-4">
          <div className="space-y-0.5">
            <FormLabel>{label}</FormLabel>
            <FormDescription>{description}</FormDescription>
          </div>
          <FormControl>
            <Switch
              checked={field.value as boolean}
              onCheckedChange={field.onChange}
            />
          </FormControl>
        </FormItem>
      )}
    />
  );

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        {textField(
          "pattern",
          "Room pattern",
          "Colon-separated segments; `*` matches exactly one segment. The rule with the most literal segments wins.",
          { className: "font-mono", placeholder: "doc:*" },
        )}
        {switchField(
          "clientPublish",
          "Clients can publish",
          "Otherwise only your server publishes (tokens still need a publish grant).",
        )}
        {switchField("presence", "Presence", "Track who is in each room.")}
        {switchField(
          "broadcastOnly",
          "Broadcast only",
          "No presence or per-member events, for very large rooms.",
        )}
        {switchField(
          "historyEnabled",
          "History",
          "Keep recent messages so clients can catch up after reconnecting.",
        )}
        {historyEnabled && (
          <div className="grid grid-cols-2 gap-4">
            {textField("historyMaxLength", "Messages kept", "1 to 10,000", {
              inputMode: "numeric",
            })}
            {textField(
              "historyRetentionSec",
              "Kept for (seconds)",
              "60 to 604,800",
              { inputMode: "numeric" },
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          {textField("maxPayloadBytes", "Max payload (bytes)", undefined, {
            inputMode: "numeric",
          })}
          {textField(
            "publishRatePerSec",
            "Client publishes / second",
            undefined,
            { inputMode: "decimal" },
          )}
        </div>
        {textField("maxMembers", "Max members", "Leave empty for no limit.", {
          inputMode: "numeric",
        })}
        <FormField
          control={form.control}
          name="yjsMode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Yjs mode</FormLabel>
              <Select
                value={field.value}
                onValueChange={(value) => value && field.onChange(value)}
              >
                <FormControl>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {kYjsModes.map((mode) => (
                    <SelectItem key={mode.value} value={mode.value}>
                      {mode.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="origins"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Allowed origins (optional)</FormLabel>
              <FormControl>
                <Textarea
                  className="font-mono"
                  placeholder="https://app.example.com"
                  {...field}
                />
              </FormControl>
              <FormDescription>
                Narrows the key&apos;s origins for these rooms. One per line.
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="webhookEvents"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Webhook events</FormLabel>
              <div className="grid grid-cols-2 gap-2">
                {kRealtimeWebhookEvents.map((event) => (
                  <label
                    key={event}
                    className="flex items-center gap-2 text-sm font-mono"
                  >
                    <Checkbox
                      checked={field.value.includes(event)}
                      onCheckedChange={(checked) =>
                        field.onChange(
                          checked
                            ? [...field.value, event]
                            : field.value.filter((e) => e !== event),
                        )
                      }
                    />
                    {event}
                  </label>
                ))}
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
        {textField(
          "webhookUrl",
          "Webhook URL",
          "Signed batches of the events above are POSTed here. https only. Leave empty to turn webhooks off.",
          { className: "font-mono", placeholder: "https://api.example.com/hooks/realtime" },
        )}
        {rule && hasWebhookUrl && (
          <>
            {switchField(
              "rotateWebhookSecret",
              "Issue a new signing secret",
              "The current secret stops working immediately. The new one is shown once after saving.",
            )}
          </>
        )}
        <Button
          type="submit"
          className="w-full"
          disabled={form.formState.isSubmitting}
        >
          {rule ? "Save rule" : "Add rule"}
        </Button>
      </form>
    </Form>
  );
}
