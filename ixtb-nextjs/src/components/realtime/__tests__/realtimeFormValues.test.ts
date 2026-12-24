import { generateKeyPairSync } from "node:crypto";
import type { IRealtimeRule } from "fimidx-core/definitions/realtime";
import { describe, expect, it } from "vitest";
import {
  emptyRealtimeKeyForm,
  emptyRealtimeRuleForm,
  parseOrigins,
  realtimeRuleToForm,
  toAddRealtimeKeyArgs,
  toAddRealtimeRuleArgs,
  toUpdateRealtimeKeyArgs,
  toUpdateRealtimeRuleArgs,
} from "../realtimeFormValues";

const publicKey = () =>
  generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" })
    .x as string;

describe("realtime key form", () => {
  it("parses origins from lines or commas", () => {
    expect(
      parseOrigins(" https://a.example.com,\nhttps://b.example.com \n\n"),
    ).toEqual(["https://a.example.com", "https://b.example.com"]);
  });

  it("builds add args and omits a blank issuer", () => {
    const key = publicKey();
    const result = toAddRealtimeKeyArgs("proj_1", {
      ...emptyRealtimeKeyForm(),
      name: " web ",
      publicKey: key,
      origins: "https://app.example.com",
    });
    expect(result).toEqual({
      args: {
        projectId: "proj_1",
        name: "web",
        publicKey: key,
        allowedOrigins: ["https://app.example.com"],
        allowNoOrigin: false,
      },
    });
  });

  it("reports schema errors on the matching form fields", () => {
    const result = toAddRealtimeKeyArgs("proj_1", {
      ...emptyRealtimeKeyForm(),
      name: "",
      publicKey: "not-a-key",
      origins: "https://app.example.com/path",
    });
    expect(Object.keys(result.errors ?? {}).sort()).toEqual([
      "name",
      "origins",
      "publicKey",
    ]);
    expect(result.errors?.origins).toMatch(/no path/);
  });

  it("maps update errors past the `update` wrapper", () => {
    const result = toUpdateRealtimeKeyArgs("proj_1", { id: "key_1" } as never, {
      ...emptyRealtimeKeyForm(),
      name: "x",
      origins: "ftp://bad",
    });
    expect(result.errors).toEqual({ origins: expect.any(String) });
  });
});

describe("realtime rule form", () => {
  it("builds add args with history, limits and origins", () => {
    const result = toAddRealtimeRuleArgs("proj_1", {
      ...emptyRealtimeRuleForm(),
      pattern: "doc:*",
      clientPublish: true,
      historyEnabled: true,
      historyMaxLength: "50",
      historyRetentionSec: "600",
      maxMembers: "10",
      webhookEvents: ["member.joined"],
      origins: "https://app.example.com",
    });
    expect(result.args).toMatchObject({
      projectId: "proj_1",
      pattern: "doc:*",
      clientPublish: true,
      history: { maxLength: 50, retentionSec: 600 },
      maxMembers: 10,
      maxPayloadBytes: 65536,
      webhookEvents: ["member.joined"],
      allowedOrigins: ["https://app.example.com"],
    });
  });

  it("sends null for disabled history, no member cap and no origins", () => {
    const result = toAddRealtimeRuleArgs("proj_1", {
      ...emptyRealtimeRuleForm(),
      pattern: "chat:*",
    });
    expect(result.args).toMatchObject({
      history: null,
      maxMembers: null,
      allowedOrigins: null,
    });
  });

  it("puts history errors on the history inputs", () => {
    const result = toAddRealtimeRuleArgs("proj_1", {
      ...emptyRealtimeRuleForm(),
      pattern: "doc:**:x",
      historyEnabled: true,
      historyMaxLength: "0",
      historyRetentionSec: "10",
      publishRatePerSec: "abc",
    });
    expect(Object.keys(result.errors ?? {}).sort()).toEqual([
      "historyMaxLength",
      "historyRetentionSec",
      "pattern",
      "publishRatePerSec",
    ]);
  });

  it("round-trips a stored rule through the form", () => {
    const rule = {
      id: "rule_1",
      pattern: "post:*",
      clientPublish: false,
      presence: true,
      history: { maxLength: 20, retentionSec: 120 },
      maxMembers: null,
      maxPayloadBytes: 1024,
      publishRatePerSec: 5,
      webhookEvents: ["room.occupied"],
      allowedOrigins: null,
      yjsMode: "relay",
      broadcastOnly: false,
    } as unknown as IRealtimeRule;
    const result = toUpdateRealtimeRuleArgs(
      "proj_1",
      rule,
      realtimeRuleToForm(rule),
    );
    expect(result.args?.update).toEqual({
      pattern: "post:*",
      clientPublish: false,
      presence: true,
      history: { maxLength: 20, retentionSec: 120 },
      maxMembers: null,
      maxPayloadBytes: 1024,
      publishRatePerSec: 5,
      broadcastOnly: false,
      yjsMode: "relay",
      allowedOrigins: null,
      webhookEvents: ["room.occupied"],
      webhookUrl: null,
    });
  });

  it("sends the webhook URL, and asks for a new secret only when set and requested", () => {
    const base = {
      ...emptyRealtimeRuleForm(),
      pattern: "post:*",
      webhookEvents: ["room.occupied" as const],
      webhookUrl: " https://api.example.com/hook ",
    };
    expect(toAddRealtimeRuleArgs("proj_1", base).args).toMatchObject({
      webhookUrl: "https://api.example.com/hook",
    });
    const rule = { id: "rule_1" } as IRealtimeRule;
    const rotated = toUpdateRealtimeRuleArgs("proj_1", rule, {
      ...base,
      rotateWebhookSecret: true,
    });
    expect(rotated.args?.update).toMatchObject({
      webhookUrl: "https://api.example.com/hook",
      rotateWebhookSecret: true,
    });
    const cleared = toUpdateRealtimeRuleArgs("proj_1", rule, {
      ...base,
      webhookUrl: "",
      rotateWebhookSecret: true,
    });
    expect(cleared.args?.update.webhookUrl).toBeNull();
    expect(cleared.args?.update).not.toHaveProperty("rotateWebhookSecret");
  });

  it("rejects webhook URLs with credentials or other schemes", () => {
    for (const webhookUrl of ["ftp://x.example.com", "https://user:pw@x.example.com"]) {
      const result = toAddRealtimeRuleArgs("proj_1", {
        ...emptyRealtimeRuleForm(),
        pattern: "post:*",
        webhookUrl,
      });
      expect(Object.keys(result.errors ?? {})).toEqual(["webhookUrl"]);
    }
  });
});
