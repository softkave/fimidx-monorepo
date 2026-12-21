import type {
  IRealtimeKey,
  IRealtimeRule,
} from "fimidx-core/definitions/realtime";
import {
  addRealtimeKeyEndpointSchema,
  addRealtimeRuleEndpointSchema,
  type AddRealtimeKeyEndpointArgs,
  type AddRealtimeRuleEndpointArgs,
  updateRealtimeKeyEndpointSchema,
  updateRealtimeRuleEndpointSchema,
  type UpdateRealtimeKeyEndpointArgs,
  type UpdateRealtimeRuleEndpointArgs,
} from "fimidx-core/definitions/realtimeApi";
import type { ZodError } from "zod";

export const kRealtimeWebhookEvents = [
  "room.occupied",
  "room.vacated",
  "member.joined",
  "member.left",
  "client.event",
] as const;

export type RealtimeWebhookEvent = (typeof kRealtimeWebhookEvents)[number];

export interface RealtimeKeyFormValues {
  name: string;
  publicKey: string;
  issuer: string;
  /** One origin per line (commas also work). */
  origins: string;
  allowNoOrigin: boolean;
}

export interface RealtimeRuleFormValues {
  pattern: string;
  clientPublish: boolean;
  presence: boolean;
  historyEnabled: boolean;
  historyMaxLength: string;
  historyRetentionSec: string;
  /** Empty for no limit. */
  maxMembers: string;
  maxPayloadBytes: string;
  publishRatePerSec: string;
  broadcastOnly: boolean;
  yjsMode: "none" | "relay" | "authority";
  /** Empty to allow any origin the key allows. */
  origins: string;
  webhookEvents: RealtimeWebhookEvent[];
  /** Empty for no webhooks. */
  webhookUrl: string;
  /** Edit only: issue a new signing secret. */
  rotateWebhookSecret: boolean;
}

export type FormResult<TArgs, TValues> =
  | { args: TArgs; errors?: undefined }
  | { args?: undefined; errors: Partial<Record<keyof TValues, string>> };

export function parseOrigins(text: string) {
  return text
    .split(/[\s,]+/)
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function toNumber(value: string) {
  return value.trim() === "" ? undefined : Number(value);
}

/** Maps zod issues on request fields back to form fields. */
function errorsFrom<TValues>(
  error: ZodError,
  fieldFor: (path: (string | number)[]) => keyof TValues,
) {
  const errors: Partial<Record<keyof TValues, string>> = {};
  for (const issue of error.issues) {
    const field = fieldFor(issue.path);
    errors[field] ??= issue.message;
  }
  return errors;
}

const kKeyFields: Record<string, keyof RealtimeKeyFormValues> = {
  name: "name",
  publicKey: "publicKey",
  issuer: "issuer",
  allowedOrigins: "origins",
  allowNoOrigin: "allowNoOrigin",
};

export function emptyRealtimeKeyForm(): RealtimeKeyFormValues {
  return {
    name: "",
    publicKey: "",
    issuer: "",
    origins: "",
    allowNoOrigin: false,
  };
}

export function realtimeKeyToForm(key: IRealtimeKey): RealtimeKeyFormValues {
  return {
    name: key.name,
    publicKey: key.publicKey,
    issuer: key.issuer,
    origins: key.allowedOrigins.join("\n"),
    allowNoOrigin: key.allowNoOrigin,
  };
}

export function toAddRealtimeKeyArgs(
  projectId: string,
  values: RealtimeKeyFormValues,
): FormResult<AddRealtimeKeyEndpointArgs, RealtimeKeyFormValues> {
  const args = {
    projectId,
    name: values.name.trim(),
    publicKey: values.publicKey.trim(),
    ...(values.issuer.trim() ? { issuer: values.issuer.trim() } : {}),
    allowedOrigins: parseOrigins(values.origins),
    allowNoOrigin: values.allowNoOrigin,
  };
  const parsed = addRealtimeKeyEndpointSchema.safeParse(args);
  return parsed.success
    ? { args }
    : {
        errors: errorsFrom(
          parsed.error,
          (path) => kKeyFields[String(path[0])] ?? "name",
        ),
      };
}

/** Only name, origins and status can change; the key itself can't. */
export function toUpdateRealtimeKeyArgs(
  projectId: string,
  key: IRealtimeKey,
  values: RealtimeKeyFormValues,
): FormResult<UpdateRealtimeKeyEndpointArgs, RealtimeKeyFormValues> {
  const args = {
    projectId,
    keyId: key.id,
    update: {
      name: values.name.trim(),
      allowedOrigins: parseOrigins(values.origins),
      allowNoOrigin: values.allowNoOrigin,
    },
  };
  const parsed = updateRealtimeKeyEndpointSchema.safeParse(args);
  return parsed.success
    ? { args }
    : {
        errors: errorsFrom(
          parsed.error,
          (path) => kKeyFields[String(path[1])] ?? "name",
        ),
      };
}

const kRuleFields: Record<string, keyof RealtimeRuleFormValues> = {
  pattern: "pattern",
  clientPublish: "clientPublish",
  presence: "presence",
  maxMembers: "maxMembers",
  maxPayloadBytes: "maxPayloadBytes",
  publishRatePerSec: "publishRatePerSec",
  broadcastOnly: "broadcastOnly",
  yjsMode: "yjsMode",
  allowedOrigins: "origins",
  webhookEvents: "webhookEvents",
  webhookUrl: "webhookUrl",
};

function ruleField(path: (string | number)[]): keyof RealtimeRuleFormValues {
  if (path[0] === "history") {
    return path[1] === "retentionSec"
      ? "historyRetentionSec"
      : "historyMaxLength";
  }
  return kRuleFields[String(path[0])] ?? "pattern";
}

export function emptyRealtimeRuleForm(): RealtimeRuleFormValues {
  return {
    pattern: "",
    clientPublish: false,
    presence: false,
    historyEnabled: false,
    historyMaxLength: "100",
    historyRetentionSec: "3600",
    maxMembers: "",
    maxPayloadBytes: String(64 * 1024),
    publishRatePerSec: "20",
    broadcastOnly: false,
    yjsMode: "none",
    origins: "",
    webhookEvents: [],
    webhookUrl: "",
    rotateWebhookSecret: false,
  };
}

export function realtimeRuleToForm(
  rule: IRealtimeRule,
): RealtimeRuleFormValues {
  const empty = emptyRealtimeRuleForm();
  return {
    pattern: rule.pattern,
    clientPublish: rule.clientPublish,
    presence: rule.presence,
    historyEnabled: rule.history !== null,
    historyMaxLength: String(rule.history?.maxLength ?? empty.historyMaxLength),
    historyRetentionSec: String(
      rule.history?.retentionSec ?? empty.historyRetentionSec,
    ),
    maxMembers: rule.maxMembers === null ? "" : String(rule.maxMembers),
    maxPayloadBytes: String(rule.maxPayloadBytes),
    publishRatePerSec: String(rule.publishRatePerSec),
    broadcastOnly: rule.broadcastOnly,
    yjsMode: rule.yjsMode,
    origins: rule.allowedOrigins?.join("\n") ?? "",
    webhookEvents: [...rule.webhookEvents],
    webhookUrl: rule.webhookUrl ?? "",
    rotateWebhookSecret: false,
  };
}

function ruleSettings(values: RealtimeRuleFormValues) {
  const origins = parseOrigins(values.origins);
  return {
    pattern: values.pattern.trim(),
    clientPublish: values.clientPublish,
    presence: values.presence,
    history: values.historyEnabled
      ? {
          maxLength: Number(values.historyMaxLength),
          retentionSec: Number(values.historyRetentionSec),
        }
      : null,
    maxMembers: toNumber(values.maxMembers) ?? null,
    maxPayloadBytes: Number(values.maxPayloadBytes),
    publishRatePerSec: Number(values.publishRatePerSec),
    broadcastOnly: values.broadcastOnly,
    yjsMode: values.yjsMode,
    allowedOrigins: origins.length ? origins : null,
    webhookEvents: values.webhookEvents,
    webhookUrl: values.webhookUrl.trim() || null,
  };
}

export function toAddRealtimeRuleArgs(
  projectId: string,
  values: RealtimeRuleFormValues,
): FormResult<AddRealtimeRuleEndpointArgs, RealtimeRuleFormValues> {
  const args = { projectId, ...ruleSettings(values) };
  const parsed = addRealtimeRuleEndpointSchema.safeParse(args);
  return parsed.success
    ? { args }
    : { errors: errorsFrom(parsed.error, ruleField) };
}

export function toUpdateRealtimeRuleArgs(
  projectId: string,
  rule: IRealtimeRule,
  values: RealtimeRuleFormValues,
): FormResult<UpdateRealtimeRuleEndpointArgs, RealtimeRuleFormValues> {
  const settings = ruleSettings(values);
  const args = {
    projectId,
    ruleId: rule.id,
    update: {
      ...settings,
      ...(values.rotateWebhookSecret && settings.webhookUrl
        ? { rotateWebhookSecret: true }
        : {}),
    },
  };
  const parsed = updateRealtimeRuleEndpointSchema.safeParse(args);
  return parsed.success
    ? { args }
    : { errors: errorsFrom(parsed.error, (path) => ruleField(path.slice(1))) };
}
