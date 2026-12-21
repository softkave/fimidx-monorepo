import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as sdk from "fimidx/realtime";
import {
  createRealtimeTokenRoute,
  generateRealtimeKeyPair,
  mintRealtimeToken,
} from "fimidx/realtime/server";
import * as core from "fimidx-core/definitions/realtime";
import * as coreProtocol from "fimidx-core/definitions/realtimeProtocol";
import {
  kRealtimeClientFrameExamples,
  kRealtimeServerFrameExamples,
} from "fimidx-core/realtime/protocolExamples";
import { addRealtimeKey } from "fimidx-core/serverHelpers/realtime/realtimeKeys";
import { addRealtimeRule } from "fimidx-core/serverHelpers/realtime/realtimeRules";
import { makeRealtimeTestProject, makeRealtimeTestRedis } from "fimidx-core/vitest/realtime";
import { connect, connectAuthed, join, startTestNode, type TestNode } from "./helpers.js";

describe("fimidx SDK protocol mirror", () => {
  it("matches fimidx-core's v1 constants", () => {
    expect(sdk.kRealtimeProtocol).toBe(core.kRealtimeProtocol);
    expect(sdk.kRealtimeAudience).toBe(core.kRealtimeAudience);
    expect(sdk.kRealtimeCloseCodes).toEqual(core.kRealtimeCloseCodes);
    expect([...sdk.kRealtimeTerminalCloseCodes].sort()).toEqual(
      [...core.kRealtimeTerminalCloseCodes].sort()
    );
    expect(sdk.kRealtimeErrorCodes).toEqual(coreProtocol.kRealtimeErrorCodes);
    expect(sdk.kRealtimeGrantOps).toEqual(core.kRealtimeGrantOps);
    expect(sdk.kRealtimeReservedEventPrefixes).toEqual(
      coreProtocol.kRealtimeReservedEventPrefixes
    );
    const samples = ["post", "post:1", "a.b-c_d:2", "post:*", "*", "post::1", ":x", "x:", "a b", "a/b", "é", "post:**", "*:*"];
    for (const sample of samples) {
      expect(sdk.kRealtimeRoomNameRegex.test(sample)).toBe(core.kRealtimeRoomNameRegex.test(sample));
      expect(sdk.kRealtimeRoomPatternRegex.test(sample)).toBe(core.kRealtimeRoomPatternRegex.test(sample));
    }
    expect(sdk.kRealtimeTokenLimits).toMatchObject({
      maxTokenLifetimeSec: core.kRealtimeLimits.maxTokenLifetimeSec,
      clockSkewSec: core.kRealtimeLimits.clockSkewSec,
      maxGrants: core.kRealtimeLimits.maxGrants,
      maxRoomNameLength: core.kRealtimeLimits.maxRoomNameLength,
      maxRoomSegments: core.kRealtimeLimits.maxRoomSegments,
    });
    for (let code = 1000; code < 5000; code++) {
      expect(sdk.isRealtimeTerminalCloseCode(code)).toBe(core.isRealtimeTerminalCloseCode(code));
    }
  });

  it("types every frozen frame example", () => {
    // Compile-time: the frozen examples must be assignable to the SDK types.
    const client: Record<string, sdk.RealtimeClientFrame> = kRealtimeClientFrameExamples;
    const server: Record<string, sdk.RealtimeServerFrame> = kRealtimeServerFrameExamples;
    expect(Object.keys(client).length).toBeGreaterThan(0);
    expect(Object.keys(server).length).toBeGreaterThan(0);
  });
});

describe("tokens minted by the fimidx SDK", () => {
  let node: TestNode;
  let redis: Awaited<ReturnType<typeof makeRealtimeTestRedis>>;

  beforeAll(async () => {
    redis = await makeRealtimeTestRedis();
    node = await startTestNode();
  });

  afterAll(async () => {
    await node?.close();
    await redis?.close();
  });

  async function registerApp() {
    const project = makeRealtimeTestProject();
    const pair = generateRealtimeKeyPair();
    const key = await addRealtimeKey({
      ...project,
      args: { name: "app", publicKey: pair.publicKey, allowNoOrigin: true },
      redis,
    });
    await addRealtimeRule({ ...project, args: { pattern: "post:*", clientPublish: true }, redis });
    return {
      project,
      signingKey: { privateKey: pair.privateKey, kid: key.kid, projectId: project.projectId },
    };
  }

  it("authenticate and join through the Next.js route helper", async () => {
    const { signingKey } = await registerApp();
    const POST = createRealtimeTokenRoute({
      key: signingKey,
      authorize: (_request, body) => {
        const { postId } = body as { postId: string };
        return {
          sub: "reader-1",
          info: { name: "Reader" },
          grants: [{ room: `post:${postId}`, ops: ["subscribe", "publish"] }],
        };
      },
    });

    const res = await POST(
      new Request("https://app.test/api/realtime/token", {
        method: "POST",
        body: JSON.stringify({ postId: "7" }),
      })
    );
    const { token, expiresAt } = (await res.json()) as { token: string; expiresAt: number };
    const { client, authenticated } = await connectAuthed(node.url, token);
    expect(authenticated.expiresAt).toBe(expiresAt);
    await join(client, "post:7");

    client.send({ op: "join", id: "other", room: "post:8" });
    expect(await client.waitFor("error", (f) => f.id === "other")).toMatchObject({
      code: "forbidden",
    });
    client.close();
  });

  it("are rejected with another project's key or a wrong kid", async () => {
    const a = await registerApp();
    const b = await registerApp();

    const crossed = mintRealtimeToken(
      { ...a.signingKey, privateKey: b.signingKey.privateKey },
      { sub: "u", grants: [{ room: "post:1", ops: ["subscribe"] }] }
    );
    const wrongKid = mintRealtimeToken(
      { ...a.signingKey, kid: b.signingKey.kid },
      { sub: "u", grants: [{ room: "post:1", ops: ["subscribe"] }] }
    );
    for (const { token } of [crossed, wrongKid]) {
      const client = await connect(node.url);
      client.send({ op: "auth", token });
      expect((await client.closed).code).toBe(sdk.kRealtimeCloseCodes.invalidToken);
    }
  });
});
