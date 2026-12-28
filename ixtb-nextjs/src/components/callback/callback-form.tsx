"use client";

import { kApiCallbackKeys } from "@/src/lib/clientApi/apikeys";
import { addCallback, updateCallback } from "@/src/lib/clientApi/callback";
import { kClientPaths } from "@/src/lib/clientHelpers/clientPaths";
import { useRouter } from "@/src/lib/clientHooks/useRouter";
import {
  callbackMethodSchema,
  ICallback,
} from "fimidx-core/definitions/callback";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { useCallback, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { mutate } from "swr";
import { z } from "zod";
import { Button } from "../ui/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "../ui/form";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { DateTimePicker } from "../ui/date-picker";

const callbackFormSchema = z
  .object({
    name: z.string().min(1, "Name is required"),
    description: z.string().optional(),
    url: z.string().url("Enter a valid URL"),
    method: callbackMethodSchema,
    requestHeaders: z.string().optional(),
    requestBody: z.string().optional(),
    scheduleMode: z.enum(["timeout", "interval"]),
    timeout: z.string().optional().nullable(),
    intervalFrom: z.string().optional().nullable(),
    intervalMs: z.coerce.number().int().min(1000).optional().nullable(),
    rotateSigningSecret: z.boolean().optional(),
  })
  .superRefine((values, ctx) => {
    if (values.scheduleMode === "timeout" && !values.timeout) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Timeout is required for one-shot callbacks",
        path: ["timeout"],
      });
    }
    if (values.scheduleMode === "interval") {
      if (!values.intervalFrom) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Interval start is required",
          path: ["intervalFrom"],
        });
      }
      if (!values.intervalMs) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Interval (ms) is required",
          path: ["intervalMs"],
        });
      }
    }
    if (values.requestHeaders?.trim()) {
      try {
        const parsed = JSON.parse(values.requestHeaders);
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed)
        ) {
          throw new Error("Headers must be a JSON object");
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Headers must be valid JSON object",
          path: ["requestHeaders"],
        });
      }
    }
  });

export type CallbackFormValues = z.infer<typeof callbackFormSchema>;

function toLocalInputValue(value: Date | number | string | null | undefined) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localInputToIso(value: string | null | undefined) {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
}

export interface ICallbackFormProps {
  orgId: string;
  projectId: string;
  callback?: ICallback;
  onSubmitComplete?: (callback?: ICallback) => void;
}

export function CallbackForm(props: ICallbackFormProps) {
  const { orgId, projectId, callback, onSubmitComplete } = props;
  const router = useRouter();
  // Keep the one-time response above the form, which resets on SWR refresh.
  const [pending, setPending] = useState<ICallback>();
  const [revealed, setRevealed] = useState(false);

  const [finishing, setFinishing] = useState(false);

  async function finish(saved: ICallback) {
    setFinishing(true);
    setPending(undefined);
    setRevealed(false);
    const publicCallback = { ...saved };
    delete publicCallback.signingSecret;
    try {
      await revalidateCallbacks();
    } catch {
      toast.error(
        "Callback saved. Refresh the page to see the latest changes."
      );
    }
    setFinishing(false);
    onSubmitComplete?.(publicCallback);
    if (!callback) {
      router.push(
        kClientPaths.app.org.project.callbacks.single(
          orgId,
          projectId,
          saved.id
        )
      );
    }
  }

  if (finishing) return <p role="status">Refreshing callbacks…</p>;

  const secret = pending?.signingSecret;
  if (pending && secret) {
    return (
      <Dialog open>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Save your callback signing secret</DialogTitle>
            <DialogDescription>
              Store this secret securely and configure your receiver to verify
              callback signatures. Once you continue, you’ll need to rotate the
              secret to get a new one.
            </DialogDescription>
          </DialogHeader>
          {revealed && (
            <code className="break-all select-all rounded bg-muted p-3">
              {secret}
            </code>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setRevealed(!revealed)}>
              {revealed ? "Hide" : "Reveal"}
            </Button>
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret);
                  toast.success("Signing secret copied");
                } catch {
                  setRevealed(true);
                  toast.error(
                    "Copy failed. Select the secret and copy it manually."
                  );
                }
              }}
            >
              Copy secret
            </Button>
          </div>
          <Button onClick={() => finish(pending)}>I’ve saved the secret</Button>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <CallbackFields
      key={String(callback?.updatedAt)}
      projectId={projectId}
      callback={callback}
      onSaved={async (saved) => {
        if (saved.signingSecret) setPending(saved);
        else await finish(saved);
      }}
    />
  );
}

async function revalidateCallbacks() {
  await mutate(
    (key) =>
      Array.isArray(key) &&
      typeof key[0] === "string" &&
      key[0].startsWith(kApiCallbackKeys.getCallbacks()),
    undefined,
    { revalidate: true }
  );
}

function CallbackFields({
  projectId,
  callback,
  onSaved,
}: {
  projectId: string;
  callback?: ICallback;
  onSaved: (saved: ICallback) => Promise<void>;
}) {
  const isEdit = Boolean(callback);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const form = useForm<CallbackFormValues>({
    resolver: zodResolver(callbackFormSchema),
    defaultValues: {
      name: callback?.name ?? "",
      description: callback?.description ?? "",
      url: callback?.url ?? "",
      method: (callback?.method as CallbackFormValues["method"]) ?? "POST",
      requestHeaders: callback?.requestHeaders
        ? JSON.stringify(callback.requestHeaders, null, 2)
        : "",
      requestBody: callback?.requestBody ?? "",
      scheduleMode: callback?.intervalMs ? "interval" : "timeout",
      timeout: toLocalInputValue(callback?.timeout),
      intervalFrom: toLocalInputValue(callback?.intervalFrom),
      intervalMs: callback?.intervalMs ?? 60_000,
      rotateSigningSecret: false,
    },
  });

  const scheduleMode = form.watch("scheduleMode");

  const onSubmit = useCallback(
    async (values: CallbackFormValues) => {
      setIsSubmitting(true);
      try {
        let headers: Record<string, string> | undefined;
        if (values.requestHeaders?.trim()) {
          headers = JSON.parse(values.requestHeaders) as Record<string, string>;
        }

        const schedule =
          values.scheduleMode === "timeout"
            ? {
                timeout: localInputToIso(values.timeout),
                intervalFrom: null as null,
                intervalMs: null as null,
              }
            : {
                timeout: null as null,
                intervalFrom: localInputToIso(values.intervalFrom),
                intervalMs: values.intervalMs ?? null,
              };

        if (isEdit && callback) {
          const result = await updateCallback(callback.id, {
            query: {
              projectId,
              id: { eq: callback.id },
            },
            update: {
              name: values.name,
              description: values.description || null,
              url: values.url,
              method: values.method,
              requestHeaders: headers ?? null,
              requestBody: values.requestBody || null,
              ...schedule,
              rotateSigningSecret: values.rotateSigningSecret || undefined,
            },
          });
          toast.success("Callback updated");
          await onSaved(result.callback ?? callback);
        } else {
          const result = await addCallback({
            projectId,
            name: values.name,
            description: values.description || undefined,
            url: values.url,
            method: values.method,
            requestHeaders: headers,
            requestBody: values.requestBody || undefined,
            timeout: schedule.timeout ?? undefined,
            intervalFrom: schedule.intervalFrom ?? undefined,
            intervalMs: schedule.intervalMs ?? undefined,
          });
          toast.success("Callback created");
          await onSaved(result.callback);
        }
      } catch {
        toast.error(
          isEdit ? "Failed to update callback" : "Failed to create callback"
        );
      } finally {
        setIsSubmitting(false);
      }
    },
    [callback, isEdit, onSaved, projectId]
  );

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        className="flex flex-col gap-4"
      >
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Name</FormLabel>
              <FormControl>
                <Input {...field} placeholder="My callback" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Description</FormLabel>
              <FormControl>
                <Textarea {...field} placeholder="Optional" rows={2} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="url"
          render={({ field }) => (
            <FormItem>
              <FormLabel>URL</FormLabel>
              <FormControl>
                <Input {...field} placeholder="https://example.com/hook" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="method"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Method</FormLabel>
              <Select value={field.value} onValueChange={field.onChange}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {callbackMethodSchema.options.map((method) => (
                    <SelectItem key={method} value={method}>
                      {method}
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
          name="requestHeaders"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Headers (JSON)</FormLabel>
              <FormControl>
                <Textarea
                  {...field}
                  placeholder='{"Authorization":"Bearer …"}'
                  rows={3}
                  className="font-mono text-sm"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="requestBody"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Body</FormLabel>
              <FormControl>
                <Textarea
                  {...field}
                  placeholder="Optional request body"
                  rows={4}
                  className="font-mono text-sm"
                />
              </FormControl>
              <FormDescription>Ignored for GET requests.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="scheduleMode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Schedule</FormLabel>
              <FormControl>
                <ToggleGroup
                  variant="outline"
                  value={[field.value]}
                  onValueChange={(value) => {
                    if (value[0]) field.onChange(value[0]);
                  }}
                  className="justify-start"
                >
                  <ToggleGroupItem value="timeout">One-shot</ToggleGroupItem>
                  <ToggleGroupItem value="interval">Interval</ToggleGroupItem>
                </ToggleGroup>
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {scheduleMode === "timeout" ? (
          <FormField
            control={form.control}
            name="timeout"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Run at</FormLabel>
                <FormControl>
                  <DateTimePicker
                    value={field.value}
                    onChange={field.onChange}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : (
          <>
            <FormField
              control={form.control}
              name="intervalFrom"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Start at</FormLabel>
                  <FormControl>
                    <Input
                      type="datetime-local"
                      value={field.value ?? ""}
                      onChange={field.onChange}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="intervalMs"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Interval (ms)</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      min={1000}
                      value={field.value ?? ""}
                      onChange={field.onChange}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </>
        )}

        {isEdit ? (
          <FormField
            control={form.control}
            name="rotateSigningSecret"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center gap-2 space-y-0">
                <FormControl>
                  <input
                    type="checkbox"
                    checked={Boolean(field.value)}
                    onChange={(e) => field.onChange(e.target.checked)}
                  />
                </FormControl>
                <FormLabel className="font-normal">
                  Rotate signing secret
                </FormLabel>
              </FormItem>
            )}
          />
        ) : null}

        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? (
            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
          ) : null}
          {isEdit ? "Save changes" : "Create callback"}
        </Button>
      </form>
    </Form>
  );
}
