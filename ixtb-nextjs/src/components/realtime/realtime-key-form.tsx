"use client";

import {
  addRealtimeKey,
  updateRealtimeKey,
} from "@/src/lib/clientApi/realtime";
import { useMutationHandler } from "@/src/lib/clientApi/utils";
import type { IRealtimeKey } from "fimidx-core/definitions/realtime";
import { useCallback } from "react";
import { useForm } from "react-hook-form";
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
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  emptyRealtimeKeyForm,
  realtimeKeyToForm,
  type RealtimeKeyFormValues,
  toAddRealtimeKeyArgs,
  toUpdateRealtimeKeyArgs,
} from "./realtimeFormValues";

export function RealtimeKeyForm(props: {
  projectId: string;
  realtimeKey?: IRealtimeKey;
  onSubmitComplete: (key: IRealtimeKey) => void;
}) {
  const { projectId, realtimeKey, onSubmitComplete } = props;
  const form = useForm<RealtimeKeyFormValues>({
    defaultValues: realtimeKey
      ? realtimeKeyToForm(realtimeKey)
      : emptyRealtimeKeyForm(),
  });
  const add = useMutationHandler(addRealtimeKey);
  const update = useMutationHandler(updateRealtimeKey);

  const onSubmit = useCallback(
    async (values: RealtimeKeyFormValues) => {
      const result = realtimeKey
        ? toUpdateRealtimeKeyArgs(projectId, realtimeKey, values)
        : toAddRealtimeKeyArgs(projectId, values);
      if (result.errors) {
        for (const [field, message] of Object.entries(result.errors)) {
          form.setError(field as keyof RealtimeKeyFormValues, { message });
        }
        return;
      }

      try {
        const { key } = realtimeKey
          ? await update(result.args as Parameters<typeof update>[0])
          : await add(result.args as Parameters<typeof add>[0]);
        onSubmitComplete(key);
      } catch {
        // useMutationHandler shows the error
      }
    },
    [add, update, form, onSubmitComplete, projectId, realtimeKey],
  );

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Name</FormLabel>
              <FormControl>
                <Input placeholder="web app signer" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="publicKey"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Public key</FormLabel>
              <FormControl>
                <Input
                  className="font-mono"
                  placeholder="43-character base64url Ed25519 key"
                  disabled={!!realtimeKey}
                  {...field}
                />
              </FormControl>
              <FormDescription>
                {realtimeKey
                  ? "Keys can't be changed. Add a new key to rotate."
                  : "The `publicKey` from generateRealtimeKeyPair(). Keep the private key on your server."}
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        {!realtimeKey && (
          <FormField
            control={form.control}
            name="issuer"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Issuer (optional)</FormLabel>
                <FormControl>
                  <Input
                    placeholder={`fimidx:project:${projectId}`}
                    {...field}
                  />
                </FormControl>
                <FormDescription>
                  The `iss` claim your tokens will carry.
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        )}
        <FormField
          control={form.control}
          name="origins"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Allowed origins</FormLabel>
              <FormControl>
                <Textarea
                  className="font-mono"
                  placeholder={"https://app.example.com\nhttp://localhost:3000"}
                  {...field}
                />
              </FormControl>
              <FormDescription>
                One per line. Browsers on other origins can&apos;t connect with
                tokens signed by this key.
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="allowNoOrigin"
          render={({ field }) => (
            <FormItem className="flex flex-row items-center justify-between rounded-md border p-4">
              <div className="space-y-0.5">
                <FormLabel>Allow clients without an origin</FormLabel>
                <FormDescription>
                  For servers and native apps, which send no Origin header.
                </FormDescription>
              </div>
              <FormControl>
                <Switch
                  checked={field.value}
                  onCheckedChange={field.onChange}
                />
              </FormControl>
            </FormItem>
          )}
        />
        <Button
          type="submit"
          className="w-full"
          disabled={form.formState.isSubmitting}
        >
          {realtimeKey ? "Save key" : "Add key"}
        </Button>
      </form>
    </Form>
  );
}
